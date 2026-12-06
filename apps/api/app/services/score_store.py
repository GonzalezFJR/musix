"""Lectura/escritura de la partitura (`.mu6`) de un proyecto: ETag, historial y gzip.

ETag. Es un hash del JSON de la partitura. Lo comparten el editor web
(`PATCH /api/projects/{id}`), la Score API y el servidor MCP: quien escribe dice de
qué versión partió (`expected`) y, si ya no es la guardada, no se pisa nada
(`ScoreConflict` → 409). La comprobación es atómica: comparar y escribir lo hace el
propio almacenamiento (`put_if`: `If-Match` en S3).

Compresión. Se guarda con gzip (un `.mu6` comprime ~70×). Las partituras antiguas,
sin comprimir, se siguen leyendo; el ETag se calcula siempre sobre el JSON, así que
no cambia al comprimir.

Historial. Cada escritura deja una versión (`ScoreVersion` + copia comprimida en
`versions/`), para deshacer lo que haga un asistente o una mala edición:
  • Los guardados del editor seguidos (menos de EDITOR_COALESCE entre uno y otro) se
    funden en una sola versión; las escrituras del MCP y de la API, nunca.
  • La primera vez que se escribe un proyecto sin historial, antes se guarda su
    estado anterior, para poder volver a él.
  • Se conservan las últimas VERSIONS_KEEP versiones por proyecto.
El historial es best-effort: si falla, el guardado ya hecho no se deshace.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
from dataclasses import dataclass
from datetime import timedelta
from typing import Optional, Union

from ..models import Project, ScoreVersion, utcnow
from ..storage import PreconditionFailed, get_storage, score_key, version_key

logger = logging.getLogger(__name__)

GZIP_MAGIC = b"\x1f\x8b"
VERSIONS_KEEP = 50
EDITOR_COALESCE = timedelta(minutes=10)


class ScoreConflict(Exception):
    """La partitura cambió desde que el cliente la leyó."""


@dataclass(frozen=True)
class StoredScore:
    raw: bytes  # JSON del `.mu6`
    blob: bytes  # bytes tal como están en el almacenamiento (gzip o no)

    @property
    def etag(self) -> str:
        return etag_of(self.raw)


def etag_of(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()[:16]


def pack(raw: bytes) -> bytes:
    # mtime=0: mismo contenido → mismos bytes.
    return gzip.compress(raw, compresslevel=6, mtime=0)


def unpack(blob: bytes) -> bytes:
    return gzip.decompress(blob) if blob[:2] == GZIP_MAGIC else blob


def load(project: Project) -> Optional[StoredScore]:
    if not project.has_score:
        return None
    try:
        blob = get_storage().get(score_key(project.owner_id, project.id))
    except FileNotFoundError:
        return None
    return StoredScore(raw=unpack(blob), blob=blob)


def load_raw(project: Project) -> Optional[bytes]:
    stored = load(project)
    return stored.raw if stored else None


def serialize(score: Union[dict, bytes], *, canonical: bool = False) -> bytes:
    if isinstance(score, bytes):
        return score
    return json.dumps(score, sort_keys=canonical, separators=(",", ":")).encode()


class _Unchecked:
    """`expected` por defecto: escribir sin comprobar qué había."""


UNCHECKED = _Unchecked()


def save(
    project: Project,
    score: Union[dict, bytes],
    *,
    repos,
    source: str,
    label: str = "",
    expected: Union[StoredScore, None, _Unchecked] = UNCHECKED,
    canonical: bool = False,
) -> str:
    """Guarda la partitura y devuelve su ETag.

    `expected`: lo que el cliente leyó. Si se da y ya no es lo guardado →
    `ScoreConflict` sin escribir nada. `None` = el proyecto no tenía partitura.
    `canonical` ordena las claves (serialización estable, la usan Score API y MCP).
    No toca el registro del proyecto (`has_score`, `updated_at`): eso es del llamador.
    """
    raw = serialize(score, canonical=canonical)
    blob = pack(raw)
    storage = get_storage()
    key = score_key(project.owner_id, project.id)

    previous: Optional[StoredScore]
    if isinstance(expected, StoredScore):
        previous = expected
    elif expected is None:
        previous = None
    else:
        previous = load(project)
    history = _versions(repos, project)
    if not history and previous is not None and previous.raw != raw:
        _snapshot_previous(repos, project, previous)

    if isinstance(expected, StoredScore):
        try:
            storage.put_if(key, blob, previous=expected.blob)
        except PreconditionFailed as exc:
            raise ScoreConflict(project.id) from exc
    else:
        storage.put(key, blob)

    etag = etag_of(raw)
    if previous is None or previous.raw != raw:
        _record(repos, project, blob, raw, etag, source=source, label=label, history=history)
    return etag


# ── Historial ────────────────────────────────────────────────────
def _versions(repos, project: Project) -> list[ScoreVersion]:
    try:
        return repos.versions.list_for_project(project.id)
    except Exception:  # noqa: BLE001
        logger.exception("No se pudo leer el historial de %s", project.id)
        return []


def _snapshot_previous(repos, project: Project, previous: StoredScore) -> None:
    version = ScoreVersion(
        project_id=project.id,
        owner_id=project.owner_id,
        etag=previous.etag,
        size=len(previous.raw),
        source="previous",
        label="Estado antes del historial",
        created_at=min(project.updated_at, utcnow() - timedelta(seconds=1)),
    )
    try:
        get_storage().put(version_key(project.owner_id, project.id, version.id), pack(previous.raw))
        repos.versions.put(version)
    except Exception:  # noqa: BLE001
        logger.exception("No se pudo guardar el estado anterior de %s", project.id)


def _record(repos, project: Project, blob: bytes, raw: bytes, etag: str, *, source: str,
            label: str, history: list[ScoreVersion]) -> None:
    try:
        storage = get_storage()
        now = utcnow()
        latest = history[0] if history else None
        if (
            latest is not None
            and source == "editor"
            and latest.source == "editor"
            and now - latest.created_at < EDITOR_COALESCE
        ):
            # Guardados seguidos del editor: se actualiza la última versión.
            repos.versions.delete(latest)
            latest.etag, latest.size, latest.created_at = etag, len(raw), now
            storage.put(version_key(project.owner_id, project.id, latest.id), blob)
            repos.versions.put(latest)
            return
        version = ScoreVersion(
            project_id=project.id, owner_id=project.owner_id, etag=etag, size=len(raw),
            source=source, label=label[:200], created_at=now,
        )
        storage.put(version_key(project.owner_id, project.id, version.id), blob)
        repos.versions.put(version)
        for old in history[VERSIONS_KEEP - 1 :]:
            repos.versions.delete(old)
            storage.delete(version_key(project.owner_id, project.id, old.id))
    except Exception:  # noqa: BLE001 — el guardado ya está hecho
        logger.exception("No se pudo registrar la versión de %s", project.id)


def list_versions(repos, project: Project) -> list[ScoreVersion]:
    return repos.versions.list_for_project(project.id)


def load_version(project: Project, version: ScoreVersion) -> bytes:
    """JSON de una versión guardada. FileNotFoundError si su copia no está."""
    return unpack(get_storage().get(version_key(project.owner_id, project.id, version.id)))


def restore(project: Project, version: ScoreVersion, *, repos, expected=UNCHECKED, label: str = "") -> str:
    """Vuelve a una versión: se guarda como versión nueva (deshacer también se deshace)."""
    raw = load_version(project, version)
    when = version.created_at.strftime("%d/%m %H:%M")
    return save(
        project, raw, repos=repos, source="restore", expected=expected,
        label=label or f"Restaurada la versión del {when} UTC",
    )


def purge(repos, project: Project) -> None:
    """Borra del todo un proyecto: registro, historial y ficheros."""
    from ..storage import project_prefix

    repos.projects.delete(project)
    try:
        repos.versions.delete_for_project(project.id)
    except Exception:  # noqa: BLE001
        logger.exception("No se pudo borrar el historial de %s", project.id)
    get_storage().delete_prefix(project_prefix(project.owner_id, project.id))

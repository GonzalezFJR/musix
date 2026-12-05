"""Lectura/escritura de la partitura (`.mu6`) de un proyecto + su ETag.

El ETag es un hash del contenido guardado. Lo comparten el editor web
(`PATCH /api/projects/{id}`) y la Score API (`/api/score/...`), de modo que quien
escribe puede detectar que otro cliente cambió la partitura desde que la leyó.

Nota: la comprobación (leer ETag → escribir) no es atómica; dos escrituras
simultáneas en la misma décima de segundo aún pueden pisarse. Para cerrarlo del
todo habría que usar escrituras condicionales de S3 (`If-Match`).
"""

from __future__ import annotations

import hashlib
import json
from typing import Optional

from ..models import Project
from ..storage import get_storage, score_key


def etag_of(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()[:16]


def load_raw(project: Project) -> Optional[bytes]:
    if not project.has_score:
        return None
    try:
        return get_storage().get(score_key(project.owner_id, project.id))
    except FileNotFoundError:
        return None


def save(project: Project, score: dict, *, canonical: bool = False) -> str:
    """Guarda la partitura y devuelve su ETag. `canonical` ordena las claves
    (serialización estable, usada por la Score API)."""
    raw = json.dumps(score, sort_keys=canonical, separators=(",", ":")).encode()
    get_storage().put(score_key(project.owner_id, project.id), raw)
    return etag_of(raw)

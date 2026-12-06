"""Score API — edición programática de partituras (orientada a uso por un LLM).

La partitura canónica de un proyecto se guarda como `.mu6` (JSON de AlphaTab) en el
almacenamiento. Toda mutación pasa por el sidecar `score-engine` (AlphaTab = fuente
de verdad): si AlphaTab no lo acepta, se devuelve 400 y no se persiste nada.

El editor del frontend consume el mismo `.mu6` vía `GET /api/projects/{id}`, así que
los cambios hechos por esta API se ven al abrir el proyecto.

Concurrencia: bloqueo optimista por **ETag de contenido** (hash del `.mu6`). Envía
`expected_etag` en las mutaciones para evitar pisar cambios concurrentes (→ 409). La
escritura es condicional en el propio almacenamiento, así que es atómica. Cada
mutación deja una versión en el historial del proyecto.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException, status

from ..deps import CurrentUser, Repos
from ..models import Project, utcnow
from ..schemas import (
    ScoreNewRequest,
    ScoreOpsRequest,
    ScoreOpsResponse,
    ScoreReadResponse,
)
from ..services import score_engine as se
from ..services import score_store
from ..services.ratelimit import check_score_engine_quota

router = APIRouter(prefix="/api/score", tags=["score"])


def _owned(project_id: str, user_id: str, repos) -> Project:
    project = repos.projects.get_owned(project_id, user_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Proyecto no encontrado")
    return project


def _store(project: Project, score: dict, repos, expected, label: str) -> str:
    # Serialización canónica (claves ordenadas) → ETag estable.
    try:
        etag = score_store.save(project, score, repos=repos, source="api", label=label,
                                expected=expected, canonical=True)
    except score_store.ScoreConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "La partitura cambió mientras se editaba; reintenta") from exc
    if not project.has_score:
        project.has_score = True
    project.updated_at = utcnow()
    repos.projects.update(project)
    return etag


def _engine_call(fn, *args, **kwargs):
    """Traduce errores del sidecar a respuestas HTTP."""
    try:
        return fn(*args, **kwargs)
    except se.ScoreEngineError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Partitura no válida: {exc}") from exc
    except se.ScoreEngineUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"score-engine no disponible: {exc}") from exc


@router.get("/ops")
def list_ops(user: CurrentUser) -> dict:
    """Lista de operaciones soportadas (útil para descubrir la API / tools de LLM)."""
    data = _engine_call(se._run, "ops", {})  # noqa: SLF001 — uso interno controlado
    return {"ops": data.get("ops", [])}


@router.get("/health")
def health(user: CurrentUser) -> dict:
    return {"available": se.available()}


@router.get("/{project_id}", response_model=ScoreReadResponse)
def get_score(project_id: str, user: CurrentUser, repos: Repos) -> ScoreReadResponse:
    """Devuelve la IR (vista de lectura) y el ETag actual de la partitura."""
    check_score_engine_quota(user.id)
    project = _owned(project_id, user.id, repos)
    stored = score_store.load(project)
    if stored is None:
        return ScoreReadResponse(has_score=False)
    ir = _engine_call(se.to_ir, json.loads(stored.raw))["ir"]
    return ScoreReadResponse(has_score=True, etag=stored.etag, ir=ir)


@router.post("/{project_id}/new", response_model=ScoreOpsResponse, status_code=status.HTTP_201_CREATED)
def new_score(project_id: str, data: ScoreNewRequest, user: CurrentUser, repos: Repos) -> ScoreOpsResponse:
    """Crea una partitura mínima válida en el proyecto (1 pista, 1 compás 4/4)."""
    check_score_engine_quota(user.id)
    project = _owned(project_id, user.id, repos)
    if project.has_score and not data.force:
        raise HTTPException(status.HTTP_409_CONFLICT, "El proyecto ya tiene partitura (usa force=true)")
    result = _engine_call(se.new_score, data.meta or {})
    etag = _store(project, result["score"], repos, score_store.load(project), "Score API: partitura nueva")
    return ScoreOpsResponse(etag=etag, ir=result["ir"], results=[])


@router.post("/{project_id}/ops", response_model=ScoreOpsResponse)
def apply_ops(project_id: str, data: ScoreOpsRequest, user: CurrentUser, repos: Repos) -> ScoreOpsResponse:
    """Aplica un lote atómico de operaciones de edición y persiste el resultado."""
    check_score_engine_quota(user.id)
    project = _owned(project_id, user.id, repos)
    stored = score_store.load(project)
    current_etag = stored.etag if stored is not None else None

    # Bloqueo optimista.
    if data.expected_etag is not None and data.expected_etag != current_etag:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"ETag desfasado (actual={current_etag}); recarga la partitura antes de editar",
        )

    score = json.loads(stored.raw) if stored is not None else None
    result = _engine_call(se.apply, score, data.ops, data.meta)
    etag = _store(project, result["score"], repos, stored, f"Score API: {len(data.ops)} operaciones")
    return ScoreOpsResponse(etag=etag, ir=result["ir"], results=result.get("results", []))

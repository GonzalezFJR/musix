"""Subidas y descargas por enlace firmado (M4). Ver `services/transfer.py`.

Sin sesión: el token del enlace es la credencial (vida corta, firmado). Aun así,
en cada uso se comprueba que el usuario siga existiendo y conserve el acceso.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, HTTPException, Request, Response, UploadFile, status

from ..access import has_experimental_access, has_mcp_access
from ..config import get_settings
from ..deps import Repos
from ..models import User
from ..services import audio_jobs, importer, score_engine, score_store, transfer
from ..services.limits import MB, read_capped, too_large
from ..storage import get_storage

router = APIRouter(tags=["transfer"])

MAX_SCORE_BYTES = 20 * MB
# El borde (nginx de la EC2) corta en 25 MB: un MP3 de 10 minutos a 320 kbps cabe.
MAX_AUDIO_BYTES = 25 * MB
NOT_VALID = "Enlace no válido o caducado. Pide uno nuevo a tu asistente."


def _project_url(project_id: str) -> str:
    return f"{get_settings().public_base_url.rstrip('/')}/projects/{project_id}"


def _limits(purpose: str) -> tuple[int, list[str]]:
    if purpose == "audio":
        return MAX_AUDIO_BYTES, sorted(audio_jobs.AUDIO_EXTS)
    return MAX_SCORE_BYTES, sorted(importer.SCORE_EXTS)


def _upload(token: str, repos) -> tuple[dict, User, dict]:
    payload = transfer.verify_upload(token)
    if payload is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_VALID)
    user = repos.users.get_by_id(payload["sub"])
    if user is None or not has_mcp_access(user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_VALID)
    if payload["p"] == "audio" and not has_experimental_access(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Tu cuenta no tiene acceso a los trabajos de audio.")
    state = transfer.upload_status(user.id, payload["uid"])
    if state is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_VALID)
    return payload, user, state


@router.get("/api/uploads/{token}")
def upload_info(token: str, repos: Repos) -> dict:
    """Para la página de subida: qué se espera y en qué estado está."""
    payload, _, state = _upload(token, repos)
    max_bytes, accept = _limits(payload["p"])
    args = payload.get("a") or {}
    return {
        "purpose": payload["p"],
        "status": state["status"],
        "expires_at": state["expires_at"],
        "title": args.get("title", ""),
        "engine": args.get("engine", ""),
        "accept": accept,
        "max_mb": max_bytes // MB,
        "result": state.get("result"),
        "error": state.get("error"),
    }


def _process(payload: dict, user: User, state: dict, filename: str, data: bytes, repos) -> dict:
    if state["status"] == "expired":
        raise HTTPException(status.HTTP_410_GONE, NOT_VALID)
    if state["status"] != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "Este enlace ya se usó. Pide uno nuevo a tu asistente.")
    upload_id, purpose, args = payload["uid"], payload["p"], payload.get("a") or {}
    base = {"purpose": purpose, "expires_at": state["expires_at"], "filename": filename}
    transfer.write_state(user.id, upload_id, {**base, "status": "processing"})
    try:
        if purpose == "score":
            folder_id = args.get("folder_id")
            if folder_id and repos.folders.get_owned(folder_id, user.id) is None:
                folder_id = None  # la carpeta se borró entretanto: a la raíz
            project = importer.create_project(repos, user.id, filename, data, title=args.get("title", ""),
                                              folder_id=folder_id)
            result = {"project_id": project.id, "title": project.title, "url": _project_url(project.id)}
        else:
            job = audio_jobs.from_file(repos, user.id, args["engine"], filename, data, args.get("params") or {})
            result = {"job_id": job.id, "engine": job.engine, "status": job.status}
    except (importer.ImportFailed, audio_jobs.JobRefused) as exc:
        # El enlace sigue valiendo: el usuario puede probar con otro fichero.
        transfer.write_state(user.id, upload_id, {**base, "status": "pending", "error": str(exc)})
        quota = isinstance(exc, audio_jobs.JobRefused) and exc.quota
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS if quota else status.HTTP_400_BAD_REQUEST,
                            str(exc)) from exc
    except score_engine.ScoreEngineUnavailable as exc:
        transfer.write_state(user.id, upload_id, {**base, "status": "pending",
                                                  "error": "El conversor no está disponible ahora mismo."})
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "El conversor no está disponible ahora mismo.") from exc
    done = {**base, "status": "done", "result": result,
            "completed_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    transfer.write_state(user.id, upload_id, done)
    return {"status": "done", "result": result}


@router.post("/api/uploads/{token}")
async def upload_form(token: str, file: UploadFile, repos: Repos) -> dict:
    """Subida desde la página web o con `curl -F file=@cancion.gp <url>`."""
    payload, user, state = _upload(token, repos)
    max_bytes, _ = _limits(payload["p"])
    data = await read_capped(file, max_bytes)
    return _process(payload, user, state, file.filename or "fichero", data, repos)


@router.put("/api/uploads/{token}")
async def upload_raw(token: str, request: Request, repos: Repos, filename: Optional[str] = None) -> dict:
    """Subida del cuerpo tal cual: `curl -T cancion.gp "<url>?filename=cancion.gp"`."""
    payload, user, state = _upload(token, repos)
    if not filename:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Indica ?filename=… (la extensión dice el formato)")
    max_bytes, _ = _limits(payload["p"])
    parts: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise too_large(max_bytes)
        parts.append(chunk)
    return _process(payload, user, state, filename, b"".join(parts), repos)


def _attachment(data: bytes, filename: str, mime: str) -> Response:
    # CORS abierto: el visor del chat (MCP Apps) lee la partitura desde el origen
    # aislado del cliente. Es seguro porque la credencial es el propio enlace
    # firmado, no una cookie; nada de `Allow-Credentials`.
    return Response(content=data, media_type=mime,
                    headers={"Content-Disposition": transfer.content_disposition(filename),
                             "Cache-Control": "private, no-store",
                             "Access-Control-Allow-Origin": "*"})


MIME = {".mp3": "audio/mpeg", ".mid": "audio/midi", ".json": "application/json", ".wav": "audio/wav",
        ".mu6": "application/json"}


@router.get("/api/downloads/{token}")
def download(token: str, repos: Repos) -> Response:
    payload = transfer.verify_download(token)
    if payload is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Enlace de descarga no válido o caducado")
    user = repos.users.get_by_id(payload["sub"])
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Enlace de descarga no válido o caducado")
    filename = payload.get("n") or "musix"
    if payload.get("k"):
        try:
            data = get_storage().get(payload["k"])
        except FileNotFoundError:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "El fichero ya no existe")
        ext = filename[filename.rfind("."):].lower() if "." in filename else ""
        return _attachment(data, filename, MIME.get(ext, "application/octet-stream"))

    project = repos.projects.get_owned(payload.get("pid", ""), user.id)
    stored = score_store.load(project) if project else None
    if stored is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "El proyecto ya no existe o está vacío")
    fmt = payload.get("f", "mu6")
    if fmt == "mu6":
        body = b'{"format":"musix","version":1,"app":"Musix","savedAt":' + json.dumps(
            datetime.now(timezone.utc).isoformat()).encode() + b',"prefs":{},"score":' + stored.raw + b"}"
        return _attachment(body, filename, "application/json")
    try:
        data, _, mime = score_engine.export(stored.raw, fmt)
    except score_engine.ScoreEngineError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"No se pudo exportar: {exc}") from exc
    except score_engine.ScoreEngineUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "El conversor no está disponible ahora mismo.") from exc
    return _attachment(data, filename, mime)

"""Enlaces firmados de subida y descarga (M4).

Un cliente MCP no puede mandar ficheros binarios por la conversación, y los
conectores de Claude.ai o ChatGPT solo muestran texto e imágenes. Así que los
ficheros viajan por enlaces de vida corta:

  • Subida: `create_upload_link` da una página (`/upload/<token>`, para que el
    usuario suelte el fichero en el navegador) y una URL para `curl`. Lo que llega
    se procesa al momento: una partitura se convierte en proyecto, un audio se
    encola como trabajo del Audio Lab. El cliente consulta el resultado con
    `get_upload`. Un enlace sirve una sola vez.
  • Descarga: `export_project` y los trabajos de audio devuelven un enlace que
    descarga sin sesión (el enlace ES la credencial) durante una hora.

Los enlaces son JWT firmados con la clave del servidor: no hay tabla nueva. El
estado de cada subida es un JSON pequeño en el almacenamiento del usuario
(`users/{uid}/uploads/{id}.json`), que se borra con la cuenta.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt

from ..config import get_settings
from ..ids import new_id
from ..storage import get_storage

TYP_UPLOAD = "upload"
TYP_DOWNLOAD = "download"
PURPOSES = ("score", "audio")


def _base() -> str:
    return get_settings().public_base_url.rstrip("/")


def _sign(payload: dict, minutes: int) -> tuple[str, datetime]:
    s = get_settings()
    expires = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(minutes=minutes)
    token = jwt.encode({**payload, "exp": expires}, s.secret_key, algorithm=s.algorithm)
    return token, expires


def _verify(token: str, typ: str) -> Optional[dict]:
    s = get_settings()
    try:
        payload = jwt.decode(token, s.secret_key, algorithms=[s.algorithm])
    except jwt.PyJWTError:
        return None
    return payload if payload.get("typ") == typ else None


# ── Subidas ──────────────────────────────────────────────────────
def state_key(user_id: str, upload_id: str) -> str:
    return f"users/{user_id}/uploads/{upload_id}.json"


def read_state(user_id: str, upload_id: str) -> Optional[dict]:
    try:
        return json.loads(get_storage().get(state_key(user_id, upload_id)))
    except (FileNotFoundError, ValueError):
        return None


def write_state(user_id: str, upload_id: str, state: dict) -> None:
    get_storage().put(state_key(user_id, upload_id), json.dumps(state, ensure_ascii=False).encode())


def create_upload(user_id: str, purpose: str, args: dict) -> dict:
    """Enlace de subida para `purpose` ("score" | "audio"); `args` viaja firmado
    (título, carpeta, engine…). Devuelve {upload_id, token, page_url, upload_url, expires_at}."""
    if purpose not in PURPOSES:
        raise ValueError(f"purpose: {PURPOSES}")
    upload_id = new_id()
    minutes = get_settings().transfer_link_minutes
    token, expires = _sign({"typ": TYP_UPLOAD, "sub": user_id, "uid": upload_id, "p": purpose, "a": args},
                           minutes)
    write_state(user_id, upload_id, {"status": "pending", "purpose": purpose,
                                     "expires_at": expires.isoformat()})
    return {
        "upload_id": upload_id,
        "token": token,
        "page_url": f"{_base()}/upload/{token}",
        "upload_url": f"{_base()}/api/uploads/{token}",
        "expires_at": expires.isoformat(),
    }


def verify_upload(token: str) -> Optional[dict]:
    """Payload {sub, uid, p, a, exp} de un enlace de subida válido y no caducado."""
    return _verify(token, TYP_UPLOAD)


def upload_status(user_id: str, upload_id: str) -> Optional[dict]:
    """Estado público de una subida; las pendientes caducadas salen como `expired`."""
    state = read_state(user_id, upload_id)
    if state is None:
        return None
    if state.get("status") == "pending":
        expires = datetime.fromisoformat(state["expires_at"])
        if expires < datetime.now(timezone.utc):
            state["status"] = "expired"
    return state


# ── Descargas ────────────────────────────────────────────────────
def download_url(user_id: str, *, filename: str, project_id: str = "", fmt: str = "", key: str = "") -> tuple[str, str]:
    """Enlace de descarga sin sesión: o una exportación (`project_id` + `fmt`, se
    genera al descargar con la partitura de ese momento) o un objeto guardado
    (`key`, p. ej. la salida de un trabajo de audio). Devuelve (url, caduca)."""
    if key and not key.startswith(f"users/{user_id}/"):
        raise ValueError("clave ajena")
    claims = {"typ": TYP_DOWNLOAD, "sub": user_id, "n": filename}
    if key:
        claims["k"] = key
    else:
        claims.update(pid=project_id, f=fmt)
    token, expires = _sign(claims, get_settings().transfer_link_minutes)
    return f"{_base()}/api/downloads/{token}", expires.isoformat()


def verify_download(token: str) -> Optional[dict]:
    return _verify(token, TYP_DOWNLOAD)


def content_disposition(filename: str) -> str:
    """`Content-Disposition` de descarga que aguanta tildes: las cabeceras HTTP
    son latin-1, así que va un nombre ASCII y el real en `filename*` (RFC 6266)."""
    from urllib.parse import quote

    ascii_name = filename.encode("ascii", "replace").decode().replace('"', "'").replace("?", "_")
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"

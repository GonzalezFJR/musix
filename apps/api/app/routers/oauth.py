"""Endpoints OAuth 2.1 para clientes MCP. La lógica vive en `services/oauth.py`.

  GET  /.well-known/oauth-authorization-server   metadatos (RFC 8414)
  GET  /oauth/authorize                          pantalla de consentimiento (la SPA)
  GET  /api/oauth/authorize/info                 la SPA valida la petición y la describe
  POST /api/oauth/authorize                      la SPA aprueba o deniega → URL de vuelta
  POST /api/oauth/token                          código → tokens; refresh → tokens
  POST /api/oauth/revoke                         RFC 7009
  POST /api/oauth/register                       registro dinámico (RFC 7591)
  GET/DELETE /api/oauth/grants                   "Aplicaciones conectadas" del usuario
"""

from __future__ import annotations

import base64
import logging
from typing import Optional
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from .. import audit
from ..access import allowed_scopes, has_mcp_access
from ..config import get_settings
from ..deps import CurrentUser, Repos, client_ip
from ..schemas import GrantRead
from ..services import oauth
from ..services.ratelimit import RateLimiter

logger = logging.getLogger(__name__)
router = APIRouter(tags=["oauth"])

_NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
token_limiter = RateLimiter(120, 60)  # por IP
register_limiter = RateLimiter(20, 3600)  # por IP


def _oauth_error(exc: oauth.OAuthError, *, basic: bool = False) -> JSONResponse:
    headers = dict(_NO_STORE)
    if exc.status == 401 and basic:
        headers["WWW-Authenticate"] = 'Basic realm="musix"'
    return JSONResponse(exc.body(), status_code=exc.status, headers=headers)


def _ensure_enabled() -> None:
    if not get_settings().mcp_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "OAuth no disponible")


@router.get("/.well-known/oauth-authorization-server", include_in_schema=False)
def authorization_server_metadata() -> JSONResponse:
    _ensure_enabled()
    return JSONResponse(oauth.metadata(), headers={"Cache-Control": "public, max-age=3600"})


# ── Consentimiento (lo llama la SPA con la sesión del usuario) ───
class ScopeInfo(BaseModel):
    id: str
    label: str


class AuthorizeInfo(BaseModel):
    ok: bool
    # Si ok=False: motivo y, si se puede, URL para devolver el error al cliente.
    error: str = ""
    redirect_to: Optional[str] = None
    client_id: str = ""
    client_name: str = ""
    client_uri: str = ""
    # Host al que volverá el navegador (lo que el usuario debe reconocer).
    redirect_host: str = ""
    scopes: list[ScopeInfo] = []
    # El usuario actual puede conectar clientes MCP (si no, solo puede cancelar).
    allowed: bool = False


class AuthorizeDecision(BaseModel):
    params: dict[str, str]
    approve: bool


class AuthorizeResult(BaseModel):
    redirect_to: str


def _grantable(scopes: list[str], user) -> list[str]:
    """Lo pedido que este usuario puede conceder (el audio, solo roles experimentales)."""
    allowed = allowed_scopes(user)
    return [s for s in scopes if s in allowed] or [s for s in allowed if s != "audio:run"]


def _describe(req: oauth.AuthorizeRequest, allowed: bool) -> AuthorizeInfo:
    from urllib.parse import urlsplit

    target = urlsplit(req.redirect_uri)
    return AuthorizeInfo(
        ok=True,
        client_id=req.client.client_id,
        client_name=req.client.client_name,
        client_uri=req.client.client_uri,
        redirect_host=target.hostname or target.scheme,
        scopes=[ScopeInfo(id=s, label=oauth.SCOPE_LABELS.get(s, s)) for s in req.scopes],
        allowed=allowed,
    )


@router.get("/api/oauth/authorize/info", response_model=AuthorizeInfo)
def authorize_info(request: Request, user: CurrentUser, repos: Repos) -> AuthorizeInfo:
    _ensure_enabled()
    try:
        req = oauth.validate_authorize(repos, dict(request.query_params))
    except oauth.AuthorizeError as exc:
        return AuthorizeInfo(ok=False, error=exc.description, redirect_to=exc.redirect_to)
    req.scopes = _grantable(req.scopes, user)
    return _describe(req, has_mcp_access(user))


@router.post("/api/oauth/authorize", response_model=AuthorizeResult)
def authorize_decision(data: AuthorizeDecision, user: CurrentUser, repos: Repos) -> AuthorizeResult:
    _ensure_enabled()
    try:
        req = oauth.validate_authorize(repos, data.params)
    except oauth.AuthorizeError as exc:
        if exc.redirect_to:
            return AuthorizeResult(redirect_to=exc.redirect_to)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, exc.description) from exc
    if not data.approve:
        return AuthorizeResult(
            redirect_to=req.redirect(error="access_denied", error_description="El usuario denegó el acceso")
        )
    if not has_mcp_access(user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "El acceso por MCP es experimental: de momento solo está disponible para administradores.",
        )
    req.scopes = _grantable(req.scopes, user)
    code = oauth.issue_code(repos, req, user)
    audit.record(repos, user, "oauth.authorize", req.client.client_id, req.client.client_name)
    return AuthorizeResult(redirect_to=req.redirect(code=code))


# ── Endpoints de máquina (form-urlencoded, errores OAuth) ────────
def _client_credentials(request: Request, form: dict) -> tuple[str, Optional[str], bool]:
    """(client_id, secret, usó Basic). Admite `client_secret_basic` y `_post`."""
    header = request.headers.get("authorization", "")
    if header.lower().startswith("basic "):
        try:
            raw = base64.b64decode(header[6:]).decode()
            cid, _, secret = raw.partition(":")
            return unquote(cid), unquote(secret), True
        except (ValueError, UnicodeDecodeError):
            raise oauth.OAuthError("invalid_client", "Cabecera Basic mal formada", status=401)
    return form.get("client_id", ""), form.get("client_secret") or None, False


async def _form(request: Request) -> dict:
    form = await request.form()
    return {k: v for k, v in form.items() if isinstance(v, str)}


@router.post("/api/oauth/token", include_in_schema=False)
async def token(request: Request, repos: Repos) -> JSONResponse:
    _ensure_enabled()
    basic = False
    try:
        if not token_limiter.allow(client_ip(request) or "?"):
            raise oauth.OAuthError("slow_down", "Demasiadas peticiones", status=429)
        form = await _form(request)
        client_id, secret, basic = _client_credentials(request, form)
        client = oauth.authenticate_client(repos, client_id, secret)
        grant_type = form.get("grant_type")
        if grant_type == "authorization_code":
            body = oauth.exchange_code(repos, client, form)
        elif grant_type == "refresh_token":
            body = oauth.refresh(repos, client, form)
        else:
            raise oauth.OAuthError("unsupported_grant_type", f"grant_type no soportado: {grant_type}")
    except oauth.OAuthError as exc:
        return _oauth_error(exc, basic=basic)
    return JSONResponse(body, headers=_NO_STORE)


@router.post("/api/oauth/revoke", include_in_schema=False)
async def revoke(request: Request, repos: Repos) -> JSONResponse:
    _ensure_enabled()
    form = await _form(request)
    oauth.revoke(repos, form.get("token", ""))
    return JSONResponse({}, headers=_NO_STORE)


@router.post("/api/oauth/register", include_in_schema=False)
async def register(request: Request, repos: Repos) -> JSONResponse:
    _ensure_enabled()
    if not get_settings().oauth_allow_dcr:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Registro dinámico desactivado")
    if not register_limiter.allow(client_ip(request) or "?"):
        return JSONResponse({"error": "slow_down", "error_description": "Demasiados registros"}, status_code=429)
    try:
        meta = await request.json()
    except ValueError:
        meta = None
    try:
        client, secret = oauth.register_client(repos, meta)
    except oauth.OAuthError as exc:
        return _oauth_error(exc)
    return JSONResponse(oauth.registration_response(client, secret), status_code=201, headers=_NO_STORE)


# ── Aplicaciones conectadas (sesión web) ─────────────────────────
@router.get("/api/oauth/grants", response_model=list[GrantRead])
def list_grants(user: CurrentUser, repos: Repos) -> list[GrantRead]:
    return [GrantRead(**g.model_dump()) for g in repos.oauth.list_grants(user.id)]


@router.delete("/api/oauth/grants/{grant_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_grant(grant_id: str, user: CurrentUser, repos: Repos) -> None:
    grant = repos.oauth.get_grant(user.id, grant_id)
    if grant is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conexión no encontrada")
    repos.oauth.delete_grant(grant)
    audit.record(repos, user, "grant.revoke", user.email, grant.client_name)

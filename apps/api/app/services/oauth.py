"""Servidor de autorización OAuth 2.1 de Musix (fase M2 del MCP).

Musix es a la vez servidor de autorización y servidor de recursos (`/mcp`). Los
usuarios ya existen; aquí solo se decide qué cliente (Claude.ai, ChatGPT, Claude
Code…) puede actuar en nombre de quién, con qué permisos.

  • Clientes: o se identifican con una URL https que publica sus metadatos (Client
    ID Metadata Document, la vía preferida por la especificación de MCP), o se
    registran antes por registro dinámico (RFC 7591).
  • Autorización: código + PKCE S256 obligatorio. El consentimiento lo da el usuario
    en la web (`/oauth/authorize`), con su sesión normal.
  • Tokens de acceso: JWT de 1 h con `typ=mcp`, `aud` = URL de `/mcp` y el id de la
    concesión (`gid`). El servidor MCP comprueba en cada petición que la concesión
    sigue viva, así que revocarla corta el acceso al instante.
  • Refresh tokens: opacos, guardados como hash, rotados en cada uso. Reutilizar uno
    ya usado revoca la concesión entera.

Funciones puras + repositorios; el router (`routers/oauth.py`) solo traduce HTTP.
"""

from __future__ import annotations

import base64
import hashlib
import ipaddress
import json
import secrets
import socket
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import timedelta
from typing import Optional
from urllib.parse import urlencode, urlsplit

from ..config import get_settings
from ..db import Repositories
from ..models import (
    TOKEN_SCOPES,
    OAuthClient,
    OAuthCode,
    OAuthGrant,
    OAuthRefreshToken,
    User,
    utcnow,
)
from ..security import create_mcp_token, hash_token

# Descripción de cada permiso, tal y como la ve el usuario al dar su consentimiento.
SCOPE_LABELS = {
    "projects:read": "Ver tus proyectos, carpetas y partituras",
    "projects:write": "Crear, editar, mover y borrar proyectos (con historial para deshacer)",
    "audio:run": "Lanzar trabajos de audio en el servidor: transcribir, analizar y generar MP3",
}

CODE_TTL = timedelta(minutes=5)
REFRESH_PREFIX = "mu6_rt_"
CODE_PREFIX = "mu6_ac_"
DCR_PREFIX = "mu6c_"
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
# Esquemas que nunca pueden ser destino de una redirección.
_FORBIDDEN_SCHEMES = {"javascript", "data", "file", "vbscript", "about", "blob"}
# Dos refrescos casi simultáneos del mismo cliente (reintentos, pestañas) no deben
# tomarse por un robo: dentro de esta ventana, reusar un refresh token solo falla.
REUSE_GRACE_SECONDS = 10


class OAuthError(Exception):
    """Error OAuth con su código estándar (`invalid_request`, `invalid_grant`…)."""

    def __init__(self, error: str, description: str, *, status: int = 400) -> None:
        super().__init__(description)
        self.error = error
        self.description = description
        self.status = status

    def body(self) -> dict:
        return {"error": self.error, "error_description": self.description}


class AuthorizeError(OAuthError):
    """Error de la petición de autorización. Si `redirect_to` es None, el cliente o
    su `redirect_uri` no son de fiar y el error se muestra al usuario en vez de
    devolvérselo al cliente (RFC 6749 §4.1.2.1)."""

    def __init__(self, error: str, description: str, redirect_to: Optional[str] = None) -> None:
        super().__init__(error, description)
        self.redirect_to = redirect_to


# ── URLs ─────────────────────────────────────────────────────────
def issuer() -> str:
    return get_settings().public_base_url.rstrip("/")


def resource_url() -> str:
    return issuer() + "/mcp"


def metadata() -> dict:
    """Metadatos del servidor de autorización (RFC 8414)."""
    base = issuer()
    methods = ["none", "client_secret_post", "client_secret_basic"]
    out = {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/api/oauth/token",
        "revocation_endpoint": f"{base}/api/oauth/revoke",
        "scopes_supported": list(TOKEN_SCOPES),
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": methods,
        "revocation_endpoint_auth_methods_supported": methods,
        "code_challenge_methods_supported": ["S256"],
        "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True,
        "service_documentation": f"{base}/docs",
    }
    if get_settings().oauth_allow_dcr:
        out["registration_endpoint"] = f"{base}/api/oauth/register"
    return out


# ── Redirecciones ────────────────────────────────────────────────
def valid_redirect_uri(uri: str) -> bool:
    """https a cualquier host; http solo a loopback (apps nativas, RFC 8252 §7.3);
    esquemas privados de apps nativas (`cursor://…`, RFC 8252 §7.1)."""
    try:
        parts = urlsplit(uri)
    except ValueError:
        return False
    scheme = parts.scheme.lower()
    if not scheme or parts.fragment or scheme in _FORBIDDEN_SCHEMES:
        return False
    if scheme == "https":
        return bool(parts.hostname)
    if scheme == "http":
        return parts.hostname in LOOPBACK_HOSTS
    return "." in scheme or bool(parts.path or parts.netloc)


def redirect_matches(registered: list[str], requested: str) -> bool:
    """Comparación exacta, salvo el puerto en redirecciones http a loopback (el
    cliente nativo lo elige al vuelo; RFC 8252 §7.3)."""
    if requested in registered:
        return True
    try:
        req = urlsplit(requested)
    except ValueError:
        return False
    if req.scheme != "http" or req.hostname not in LOOPBACK_HOSTS:
        return False
    for uri in registered:
        reg = urlsplit(uri)
        if (reg.scheme, reg.hostname, reg.path, reg.query) == ("http", req.hostname, req.path, req.query):
            return True
    return False


def with_params(uri: str, params: dict) -> str:
    clean = {k: v for k, v in params.items() if v is not None}
    return uri + ("&" if "?" in uri else "?") + urlencode(clean)


# ── Clientes ─────────────────────────────────────────────────────
_CIMD_TTL = 300.0
_CIMD_MAX_BYTES = 10 * 1024
_cimd_cache: dict[str, tuple[float, OAuthClient]] = {}
_cimd_lock = threading.Lock()


def is_metadata_url(client_id: str) -> bool:
    try:
        parts = urlsplit(client_id)
    except ValueError:
        return False
    return parts.scheme == "https" and bool(parts.hostname) and parts.path not in ("", "/")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401 — no seguir redirecciones
        return None


def fetch_client_document(url: str) -> bytes:
    """Descarga el documento de metadatos de un cliente. Defensas frente a SSRF: solo
    https, sin credenciales en la URL, sin redirecciones, solo direcciones públicas,
    tiempo y tamaño acotados. (Queda una ventana teórica de DNS rebinding entre la
    resolución y la conexión; el tamaño y el formato exigidos la hacen poco útil.)"""
    parts = urlsplit(url)
    if parts.username or parts.password:
        raise OAuthError("invalid_client", "La URL del cliente no puede llevar credenciales")
    try:
        infos = socket.getaddrinfo(parts.hostname, parts.port or 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise OAuthError("invalid_client", "No se pudo resolver el host del cliente") from exc
    for info in infos:
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise OAuthError("invalid_client", "El documento del cliente apunta a una dirección no pública")
    opener = urllib.request.build_opener(_NoRedirect)
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "Musix-OAuth/1"})
    try:
        with opener.open(request, timeout=5) as resp:
            if resp.status != 200:
                raise OAuthError("invalid_client", f"El documento del cliente respondió {resp.status}")
            body = resp.read(_CIMD_MAX_BYTES + 1)
    except urllib.error.URLError as exc:
        raise OAuthError("invalid_client", "No se pudo descargar el documento del cliente") from exc
    if len(body) > _CIMD_MAX_BYTES:
        raise OAuthError("invalid_client", "El documento del cliente es demasiado grande")
    return body


def _client_from_document(url: str, body: bytes) -> OAuthClient:
    try:
        doc = json.loads(body)
    except ValueError as exc:
        raise OAuthError("invalid_client", "El documento del cliente no es JSON") from exc
    if not isinstance(doc, dict) or doc.get("client_id") != url:
        raise OAuthError("invalid_client", "El documento del cliente no declara este client_id")
    uris = doc.get("redirect_uris")
    if not isinstance(uris, list) or not uris or not all(isinstance(u, str) and valid_redirect_uri(u) for u in uris):
        raise OAuthError("invalid_client", "El documento del cliente no tiene redirect_uris válidas")
    method = doc.get("token_endpoint_auth_method") or "none"
    if method != "none":
        raise OAuthError("invalid_client", f"Método de autenticación no soportado: {method}")

    def text(key: str, limit: int) -> str:
        value = doc.get(key)
        return value[:limit] if isinstance(value, str) else ""

    return OAuthClient(
        client_id=url,
        client_name=text("client_name", 100) or (urlsplit(url).hostname or url),
        client_uri=text("client_uri", 300),
        logo_uri=text("logo_uri", 300),
        redirect_uris=uris,
    )


def resolve_client(repos: Repositories, client_id: str) -> OAuthClient:
    if not client_id:
        raise OAuthError("invalid_request", "Falta client_id")
    if is_metadata_url(client_id):
        now = time.monotonic()
        with _cimd_lock:
            cached = _cimd_cache.get(client_id)
            if cached and cached[0] > now:
                return cached[1]
        client = _client_from_document(client_id, fetch_client_document(client_id))
        with _cimd_lock:
            if len(_cimd_cache) > 500:
                _cimd_cache.clear()
            _cimd_cache[client_id] = (now + _CIMD_TTL, client)
        return client
    client = repos.oauth.get_client(client_id)
    if client is None:
        raise OAuthError("invalid_client", "Cliente desconocido", status=401)
    return client


def register_client(repos: Repositories, meta: dict) -> tuple[OAuthClient, Optional[str]]:
    """Registro dinámico (RFC 7591). Devuelve el cliente y, si es confidencial, su
    secreto (solo se entrega aquí)."""
    if not isinstance(meta, dict):
        raise OAuthError("invalid_client_metadata", "Cuerpo JSON no válido")
    uris = meta.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > 10:
        raise OAuthError("invalid_redirect_uri", "redirect_uris es obligatorio (1 a 10 URIs)")
    for uri in uris:
        if not isinstance(uri, str) or len(uri) > 500 or not valid_redirect_uri(uri):
            raise OAuthError("invalid_redirect_uri", f"redirect_uri no permitida: {uri!r}")
    grant_types = meta.get("grant_types") or ["authorization_code"]
    if "authorization_code" not in grant_types:
        raise OAuthError("invalid_client_metadata", "Solo se admite el flujo authorization_code")
    method = meta.get("token_endpoint_auth_method") or "none"
    if method not in ("none", "client_secret_post", "client_secret_basic"):
        method = "none"  # RFC 7591 §3.2.1: el servidor puede sustituir el valor pedido

    def text(key: str, limit: int) -> str:
        value = meta.get(key)
        return value.strip()[:limit] if isinstance(value, str) else ""

    secret = secrets.token_urlsafe(32) if method != "none" else None
    client = OAuthClient(
        client_id=DCR_PREFIX + secrets.token_urlsafe(16),
        client_name=text("client_name", 100) or "Cliente sin nombre",
        client_uri=text("client_uri", 300),
        logo_uri=text("logo_uri", 300),
        redirect_uris=uris,
        token_endpoint_auth_method=method,
        secret_hash=hash_token(secret) if secret else "",
    )
    repos.oauth.put_client(client)
    return client, secret


def registration_response(client: OAuthClient, secret: Optional[str]) -> dict:
    out = {
        "client_id": client.client_id,
        "client_id_issued_at": int(client.created_at.timestamp()),
        "client_name": client.client_name,
        "redirect_uris": client.redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": client.token_endpoint_auth_method,
    }
    if client.client_uri:
        out["client_uri"] = client.client_uri
    if secret:
        out["client_secret"] = secret
        out["client_secret_expires_at"] = 0
    return out


def authenticate_client(repos: Repositories, client_id: str, secret: Optional[str]) -> OAuthClient:
    """Cliente del endpoint de token: los confidenciales deben presentar su secreto."""
    try:
        client = resolve_client(repos, client_id)
    except OAuthError as exc:
        raise OAuthError("invalid_client", exc.description, status=401) from exc
    if client.secret_hash:
        if not secret or not secrets.compare_digest(hash_token(secret), client.secret_hash):
            raise OAuthError("invalid_client", "Credenciales del cliente no válidas", status=401)
    return client


# ── Petición de autorización ─────────────────────────────────────
def parse_scopes(raw: Optional[str]) -> list[str]:
    """Se ignoran los permisos que no existen (p. ej. `offline_access`, que algunos
    clientes añaden por costumbre). Sin ninguno válido, se conceden todos los que hay."""
    wanted = [s for s in (raw or "").split() if s in TOKEN_SCOPES]
    return sorted(set(wanted)) or list(TOKEN_SCOPES)


def _same_resource(value: str) -> bool:
    return value.rstrip("/") == resource_url()


@dataclass
class AuthorizeRequest:
    client: OAuthClient
    redirect_uri: str
    state: Optional[str]
    code_challenge: str
    scopes: list[str]
    resource: str

    def redirect(self, **params) -> str:
        return with_params(self.redirect_uri, {**params, "state": self.state, "iss": issuer()})


def validate_authorize(repos: Repositories, params: dict) -> AuthorizeRequest:
    def p(key: str) -> Optional[str]:
        value = params.get(key)
        return value if isinstance(value, str) and value != "" else None

    # 1) Cliente y redirect_uri: si fallan, NO se redirige (no sabemos a quién).
    try:
        client = resolve_client(repos, p("client_id") or "")
    except OAuthError as exc:
        raise AuthorizeError(exc.error, exc.description) from exc
    redirect_uri = p("redirect_uri")
    if redirect_uri is None:
        if len(client.redirect_uris) != 1:
            raise AuthorizeError("invalid_request", "Falta redirect_uri")
        redirect_uri = client.redirect_uris[0]
    elif not redirect_matches(client.redirect_uris, redirect_uri):
        raise AuthorizeError("invalid_request", "redirect_uri no registrada para este cliente")

    # 2) El resto de errores se devuelven al cliente por su redirect_uri.
    state = p("state")

    def fail(error: str, description: str) -> AuthorizeError:
        return AuthorizeError(
            error, description,
            redirect_to=with_params(redirect_uri, {"error": error, "error_description": description,
                                                   "state": state, "iss": issuer()}),
        )

    if p("response_type") != "code":
        raise fail("unsupported_response_type", "Solo se admite response_type=code")
    challenge = p("code_challenge")
    if not challenge or not (43 <= len(challenge) <= 128):
        raise fail("invalid_request", "PKCE obligatorio: falta code_challenge")
    if p("code_challenge_method") != "S256":
        raise fail("invalid_request", "PKCE: solo se admite code_challenge_method=S256")
    resource = p("resource") or resource_url()
    if not _same_resource(resource):
        raise fail("invalid_target", f"Recurso desconocido: {resource}")
    return AuthorizeRequest(
        client=client,
        redirect_uri=redirect_uri,
        state=state,
        code_challenge=challenge,
        scopes=parse_scopes(p("scope")),
        resource=resource_url(),
    )


def issue_code(repos: Repositories, req: AuthorizeRequest, user: User) -> str:
    code = CODE_PREFIX + secrets.token_urlsafe(32)
    repos.oauth.put_code(
        OAuthCode(
            code_hash=hash_token(code),
            user_id=user.id,
            client_id=req.client.client_id,
            client_name=req.client.client_name,
            redirect_uri=req.redirect_uri,
            code_challenge=req.code_challenge,
            scopes=req.scopes,
            resource=req.resource,
            expires_at=utcnow() + CODE_TTL,
        )
    )
    return code


# ── Endpoint de token ────────────────────────────────────────────
def _pkce_ok(verifier: str, challenge: str) -> bool:
    digest = hashlib.sha256(verifier.encode()).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    return secrets.compare_digest(expected, challenge)


def _issue_tokens(repos: Repositories, grant: OAuthGrant, scopes: list[str]) -> dict:
    settings = get_settings()
    access = create_mcp_token(
        subject=grant.user_id,
        grant_id=grant.id,
        client_id=grant.client_id,
        scopes=scopes,
        audience=resource_url(),
        issuer=issuer(),
        minutes=settings.oauth_access_token_minutes,
    )
    refresh = REFRESH_PREFIX + secrets.token_urlsafe(32)
    repos.oauth.put_refresh(
        OAuthRefreshToken(
            token_hash=hash_token(refresh),
            grant_id=grant.id,
            user_id=grant.user_id,
            client_id=grant.client_id,
            expires_at=utcnow() + timedelta(days=settings.oauth_refresh_token_days),
        )
    )
    return {
        "access_token": access,
        "token_type": "Bearer",
        "expires_in": settings.oauth_access_token_minutes * 60,
        "refresh_token": refresh,
        "scope": " ".join(scopes),
    }


def _user_may_connect(repos: Repositories, user_id: str) -> Optional[User]:
    from ..access import has_mcp_access

    user = repos.users.get_by_id(user_id)
    return user if user is not None and has_mcp_access(user) else None


def exchange_code(repos: Repositories, client: OAuthClient, form: dict) -> dict:
    code = form.get("code") or ""
    entry = repos.oauth.take_code(hash_token(code)) if code else None  # de un solo uso
    if entry is None or entry.expires_at <= utcnow():
        raise OAuthError("invalid_grant", "Código de autorización inválido o caducado")
    if entry.client_id != client.client_id:
        raise OAuthError("invalid_grant", "El código no pertenece a este cliente")
    if form.get("redirect_uri") and form["redirect_uri"] != entry.redirect_uri:
        raise OAuthError("invalid_grant", "redirect_uri distinta de la de la autorización")
    verifier = form.get("code_verifier") or ""
    if not verifier or not _pkce_ok(verifier, entry.code_challenge):
        raise OAuthError("invalid_grant", "PKCE: code_verifier incorrecto")
    if form.get("resource") and not _same_resource(form["resource"]):
        raise OAuthError("invalid_target", "Recurso distinto del autorizado")
    if _user_may_connect(repos, entry.user_id) is None:
        raise OAuthError("invalid_grant", "El usuario ya no tiene acceso al MCP")

    # Una concesión por usuario y cliente: reautorizar la reutiliza.
    grant = next((g for g in repos.oauth.list_grants(entry.user_id) if g.client_id == client.client_id), None)
    if grant is None:
        grant = OAuthGrant(
            user_id=entry.user_id,
            client_id=client.client_id,
            client_name=entry.client_name,
            client_uri=client.client_uri,
            scopes=entry.scopes,
        )
    else:
        grant.scopes = sorted(set(grant.scopes) | set(entry.scopes))
        grant.client_name = entry.client_name or grant.client_name
    grant.last_used_at = utcnow()
    repos.oauth.put_grant(grant)
    if not is_metadata_url(client.client_id):
        repos.oauth.put_client(client)  # renueva la caducidad de los clientes que se usan
    return _issue_tokens(repos, grant, entry.scopes)


def refresh(repos: Repositories, client: OAuthClient, form: dict) -> dict:
    token = form.get("refresh_token") or ""
    token_hash = hash_token(token)
    entry = repos.oauth.get_refresh(token_hash) if token else None
    now = utcnow()
    if entry is None or entry.expires_at <= now or entry.client_id != client.client_id:
        raise OAuthError("invalid_grant", "Refresh token inválido o caducado")
    grant = repos.oauth.get_grant(entry.user_id, entry.grant_id)
    if grant is None:
        raise OAuthError("invalid_grant", "La conexión fue revocada")
    if entry.used_at is not None or not repos.oauth.mark_refresh_used(token_hash, now):
        used_at = entry.used_at or now
        if (now - used_at).total_seconds() > REUSE_GRACE_SECONDS:
            # Un refresh token ya usado vuelve a aparecer: alguien más lo tiene.
            repos.oauth.delete_grant(grant)
        raise OAuthError("invalid_grant", "Refresh token ya usado")
    if _user_may_connect(repos, entry.user_id) is None:
        raise OAuthError("invalid_grant", "El usuario ya no tiene acceso al MCP")
    scopes = grant.scopes
    if form.get("scope"):
        wanted = form["scope"].split()
        if not set(wanted) <= set(grant.scopes):
            raise OAuthError("invalid_scope", "Permisos no concedidos en la autorización original")
        scopes = sorted(set(wanted))
    if form.get("resource") and not _same_resource(form["resource"]):
        raise OAuthError("invalid_target", "Recurso distinto del autorizado")
    grant.last_used_at = now
    repos.oauth.touch_grant(grant)
    return _issue_tokens(repos, grant, scopes)


def revoke(repos: Repositories, token: str) -> None:
    """RFC 7009: revocar un refresh token o un token de acceso revoca su concesión.
    Tokens desconocidos se ignoran (siempre 200)."""
    from ..security import decode_mcp_token

    if token.startswith(REFRESH_PREFIX):
        entry = repos.oauth.get_refresh(hash_token(token))
        if entry:
            grant = repos.oauth.get_grant(entry.user_id, entry.grant_id)
            if grant:
                repos.oauth.delete_grant(grant)
        return
    payload = decode_mcp_token(token, audience=resource_url(), issuer=issuer())
    if payload:
        grant = repos.oauth.get_grant(payload["sub"], payload["gid"])
        if grant:
            repos.oauth.delete_grant(grant)

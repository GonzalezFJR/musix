"""OAuth 2.1 para clientes MCP (fase M2), sesiones web revocables y auditoría."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app import mcp_server
from app.main import app
from app.routers import oauth as oauth_router
from app.services import oauth

from .conftest import SEED_ADMIN, accept, invite, login

BASE = "https://musix.test"
RESOURCE = f"{BASE}/mcp"
REDIRECT = "https://client.example/callback"
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def client():
    mcp_server.limiter.reset()
    oauth_router.token_limiter.reset()
    oauth_router.register_limiter.reset()
    oauth._cimd_cache.clear()
    with TestClient(app) as c:
        yield c


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def register(client, **meta) -> dict:
    body = {"client_name": "Cliente de prueba", "redirect_uris": [REDIRECT], **meta}
    resp = client.post("/api/oauth/register", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


def auth_params(client_id: str, challenge: str, **extra) -> dict:
    return {
        "response_type": "code",
        "client_id": client_id,
        "redirect_uri": REDIRECT,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": "xyz",
        "scope": "projects:read",
        "resource": RESOURCE,
        **extra,
    }


def approve(client, headers, params) -> dict:
    """Lo que hace la SPA al pulsar «Permitir»: devuelve los parámetros de vuelta."""
    resp = client.post("/api/oauth/authorize", json={"params": params, "approve": True}, headers=headers)
    assert resp.status_code == 200, resp.text
    target = urlsplit(resp.json()["redirect_to"])
    assert f"{target.scheme}://{target.netloc}{target.path}" == params["redirect_uri"]
    return {k: v[0] for k, v in parse_qs(target.query).items()}


def exchange(client, client_id, code, verifier, **extra):
    return client.post(
        "/api/oauth/token",
        data={"grant_type": "authorization_code", "code": code, "code_verifier": verifier,
              "client_id": client_id, "redirect_uri": REDIRECT, "resource": RESOURCE, **extra},
    )


def refresh(client, client_id, token, **extra):
    return client.post(
        "/api/oauth/token",
        data={"grant_type": "refresh_token", "refresh_token": token, "client_id": client_id, **extra},
    )


def connect(client, headers) -> tuple[str, dict]:
    """Registro dinámico + autorización + canje. Devuelve (client_id, tokens)."""
    cid = register(client)["client_id"]
    verifier, challenge = pkce()
    back = approve(client, headers, auth_params(cid, challenge))
    resp = exchange(client, cid, back["code"], verifier)
    assert resp.status_code == 200, resp.text
    return cid, resp.json()


def mcp(client, token, method="tools/list"):
    return client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": {}},
        headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
    )


# ── Descubrimiento ───────────────────────────────────────────────
def test_metadata_is_discoverable_from_the_mcp_endpoint(client):
    prm = client.get("/.well-known/oauth-protected-resource/mcp").json()
    assert prm["resource"] == RESOURCE
    assert prm["authorization_servers"] == [BASE]  # sin barra final: se compara como texto
    assert prm["scopes_supported"] == ["projects:read", "projects:write", "audio:run"]

    meta = client.get("/.well-known/oauth-authorization-server").json()
    assert meta["issuer"] == BASE
    assert meta["authorization_endpoint"] == f"{BASE}/oauth/authorize"
    assert meta["token_endpoint"] == f"{BASE}/api/oauth/token"
    assert meta["registration_endpoint"] == f"{BASE}/api/oauth/register"
    assert meta["code_challenge_methods_supported"] == ["S256"]
    assert meta["client_id_metadata_document_supported"] is True
    assert meta["authorization_response_iss_parameter_supported"] is True
    assert "none" in meta["token_endpoint_auth_methods_supported"]


# ── Flujo completo ───────────────────────────────────────────────
def test_full_flow_refresh_rotation_and_revocation(client, admin_headers):
    cid = register(client)["client_id"]
    verifier, challenge = pkce()
    params = auth_params(cid, challenge)

    info = client.get("/api/oauth/authorize/info", params=params, headers=admin_headers).json()
    assert info["ok"] and info["allowed"] and info["client_name"] == "Cliente de prueba"
    assert info["redirect_host"] == "client.example"
    assert info["scopes"] == [{"id": "projects:read", "label": oauth.SCOPE_LABELS["projects:read"]}]

    back = approve(client, admin_headers, params)
    assert back["state"] == "xyz" and back["iss"] == BASE and back["code"].startswith("mu6_ac_")

    tokens = exchange(client, cid, back["code"], verifier)
    assert tokens.status_code == 200 and tokens.headers["cache-control"] == "no-store"
    body = tokens.json()
    assert body["token_type"] == "Bearer" and body["expires_in"] == 3600 and body["scope"] == "projects:read"
    # El código es de un solo uso.
    assert exchange(client, cid, back["code"], verifier).json()["error"] == "invalid_grant"

    # El token de acceso abre /mcp, pero no la API web; y la sesión web no abre /mcp.
    assert mcp(client, body["access_token"]).status_code == 200
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {body['access_token']}"}).status_code == 401

    # Rotación: cada refresh da un refresh token nuevo.
    rotated = refresh(client, cid, body["refresh_token"])
    assert rotated.status_code == 200, rotated.text
    second = rotated.json()
    assert second["refresh_token"] != body["refresh_token"]
    assert mcp(client, second["access_token"]).status_code == 200

    # La conexión aparece en Ajustes; revocarla corta el acceso al instante.
    grants = client.get("/api/oauth/grants", headers=admin_headers).json()
    assert [g["client_name"] for g in grants] == ["Cliente de prueba"] and grants[0]["last_used_at"]
    assert client.delete(f"/api/oauth/grants/{grants[0]['id']}", headers=admin_headers).status_code == 204
    assert mcp(client, second["access_token"]).status_code == 401
    assert refresh(client, cid, second["refresh_token"]).json()["error"] == "invalid_grant"


def test_reusing_a_refresh_token_revokes_the_connection(client, admin_headers, monkeypatch):
    cid, tokens = connect(client, admin_headers)
    fresh = refresh(client, cid, tokens["refresh_token"]).json()

    # Dentro del margen de gracia, reusar solo falla (dos refrescos casi a la vez).
    assert refresh(client, cid, tokens["refresh_token"]).json()["error"] == "invalid_grant"
    assert mcp(client, fresh["access_token"]).status_code == 200

    # Pasado el margen, reusarlo es señal de robo: se revoca la conexión entera.
    monkeypatch.setattr(oauth, "REUSE_GRACE_SECONDS", -1)
    assert refresh(client, cid, tokens["refresh_token"]).json()["error"] == "invalid_grant"
    assert mcp(client, fresh["access_token"]).status_code == 401
    assert refresh(client, cid, fresh["refresh_token"]).json()["error"] == "invalid_grant"
    assert client.get("/api/oauth/grants", headers=admin_headers).json() == []


def test_reauthorizing_the_same_client_reuses_the_connection(client, admin_headers):
    cid, _ = connect(client, admin_headers)
    verifier, challenge = pkce()
    back = approve(client, admin_headers, auth_params(cid, challenge))
    assert exchange(client, cid, back["code"], verifier).status_code == 200
    assert len(client.get("/api/oauth/grants", headers=admin_headers).json()) == 1


def test_revocation_endpoint(client, admin_headers):
    cid, tokens = connect(client, admin_headers)
    assert client.post("/api/oauth/revoke", data={"token": tokens["refresh_token"], "client_id": cid}).status_code == 200
    assert mcp(client, tokens["access_token"]).status_code == 401
    # Tokens desconocidos: 200 igualmente (RFC 7009).
    assert client.post("/api/oauth/revoke", data={"token": "basura"}).status_code == 200

    cid, tokens = connect(client, admin_headers)
    client.post("/api/oauth/revoke", data={"token": tokens["access_token"]})
    assert refresh(client, cid, tokens["refresh_token"]).json()["error"] == "invalid_grant"


# ── Validaciones de la petición ──────────────────────────────────
def test_pkce_is_mandatory_and_checked(client, admin_headers):
    cid = register(client)["client_id"]
    verifier, challenge = pkce()

    for bad in ({"code_challenge": ""}, {"code_challenge_method": "plain"}, {"response_type": "token"}):
        info = client.get("/api/oauth/authorize/info", params=auth_params(cid, challenge, **bad),
                          headers=admin_headers).json()
        assert not info["ok"] and info["redirect_to"].startswith(REDIRECT + "?error=")
        assert "state=xyz" in info["redirect_to"]

    back = approve(client, admin_headers, auth_params(cid, challenge))
    wrong = exchange(client, cid, back["code"], pkce()[0])
    assert wrong.status_code == 400 and wrong.json()["error"] == "invalid_grant"


def test_untrusted_redirects_are_never_followed(client, admin_headers):
    cid = register(client)["client_id"]
    _, challenge = pkce()
    info = client.get("/api/oauth/authorize/info",
                      params=auth_params(cid, challenge, redirect_uri="https://evil.example/cb"),
                      headers=admin_headers).json()
    assert not info["ok"] and info["redirect_to"] is None
    unknown = client.get("/api/oauth/authorize/info", params=auth_params("mu6c_nope", challenge),
                         headers=admin_headers).json()
    assert not unknown["ok"] and unknown["redirect_to"] is None
    resp = client.post("/api/oauth/authorize",
                       json={"params": auth_params("mu6c_nope", challenge), "approve": True},
                       headers=admin_headers)
    assert resp.status_code == 400


def test_registration_rules(client):
    bad = client.post("/api/oauth/register", json={"redirect_uris": ["http://evil.example/cb"]})
    assert bad.status_code == 400 and bad.json()["error"] == "invalid_redirect_uri"
    assert client.post("/api/oauth/register", json={"redirect_uris": ["javascript:alert(1)"]}).status_code == 400
    assert client.post("/api/oauth/register", json={}).status_code == 400
    ok = register(client, redirect_uris=["http://localhost:3333/callback", "cursor://anysphere.cursor/cb"])
    assert ok["token_endpoint_auth_method"] == "none" and "client_secret" not in ok


def test_loopback_redirects_may_change_port(client, admin_headers):
    cid = register(client, redirect_uris=["http://127.0.0.1:1111/callback"])["client_id"]
    verifier, challenge = pkce()
    params = auth_params(cid, challenge, redirect_uri="http://127.0.0.1:54321/callback")
    back = approve(client, admin_headers, params)
    resp = client.post("/api/oauth/token", data={
        "grant_type": "authorization_code", "code": back["code"], "code_verifier": verifier,
        "client_id": cid, "redirect_uri": "http://127.0.0.1:54321/callback"})
    assert resp.status_code == 200, resp.text


def test_wrong_resource_is_rejected(client, admin_headers):
    cid = register(client)["client_id"]
    _, challenge = pkce()
    info = client.get("/api/oauth/authorize/info",
                      params=auth_params(cid, challenge, resource="https://other.example/mcp"),
                      headers=admin_headers).json()
    assert not info["ok"] and "invalid_target" in info["redirect_to"]


def test_deny_returns_access_denied(client, admin_headers):
    cid = register(client)["client_id"]
    _, challenge = pkce()
    resp = client.post("/api/oauth/authorize",
                       json={"params": auth_params(cid, challenge), "approve": False}, headers=admin_headers)
    query = parse_qs(urlsplit(resp.json()["redirect_to"]).query)
    assert query["error"] == ["access_denied"] and query["state"] == ["xyz"] and query["iss"] == [BASE]


def test_confidential_clients_must_authenticate(client, admin_headers):
    reg = register(client, token_endpoint_auth_method="client_secret_basic")
    cid, secret = reg["client_id"], reg["client_secret"]
    verifier, challenge = pkce()
    back = approve(client, admin_headers, auth_params(cid, challenge))
    no_secret = exchange(client, cid, back["code"], verifier)
    assert no_secret.status_code == 401 and no_secret.json()["error"] == "invalid_client"

    back = approve(client, admin_headers, auth_params(cid, challenge))
    basic = base64.b64encode(f"{cid}:{secret}".encode()).decode()
    resp = client.post("/api/oauth/token", headers={"Authorization": f"Basic {basic}"}, data={
        "grant_type": "authorization_code", "code": back["code"], "code_verifier": verifier,
        "redirect_uri": REDIRECT})
    assert resp.status_code == 200, resp.text


# ── Client ID Metadata Documents ─────────────────────────────────
def test_client_id_metadata_documents(client, admin_headers, monkeypatch):
    url = "https://app.example/oauth/client.json"
    doc = {"client_id": url, "client_name": "App de ejemplo", "redirect_uris": [REDIRECT]}
    fetched = []

    def fake_fetch(u):
        fetched.append(u)
        return json.dumps(doc).encode()

    monkeypatch.setattr(oauth, "fetch_client_document", fake_fetch)
    verifier, challenge = pkce()
    info = client.get("/api/oauth/authorize/info", params=auth_params(url, challenge), headers=admin_headers).json()
    assert info["ok"] and info["client_name"] == "App de ejemplo"
    back = approve(client, admin_headers, auth_params(url, challenge))
    assert exchange(client, url, back["code"], verifier).status_code == 200
    assert fetched == [url]  # cacheado

    oauth._cimd_cache.clear()
    doc["client_id"] = "https://otra.example/client.json"  # el documento no es de esa URL
    info = client.get("/api/oauth/authorize/info", params=auth_params(url, challenge), headers=admin_headers).json()
    assert not info["ok"] and info["redirect_to"] is None


def test_client_documents_are_only_fetched_from_public_addresses():
    for url in ("https://localhost/client.json", "https://127.0.0.1/c.json", "https://10.0.0.1/c.json"):
        with pytest.raises(oauth.OAuthError):
            oauth.fetch_client_document(url)
    assert not oauth.is_metadata_url("https://app.example/")
    assert not oauth.is_metadata_url("http://app.example/client.json")


# ── Permisos ─────────────────────────────────────────────────────
def test_users_without_mcp_access_cannot_connect(client, admin_headers, user_headers, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "mcp_roles", "admin")
    cid = register(client)["client_id"]
    _, challenge = pkce()
    info = client.get("/api/oauth/authorize/info", params=auth_params(cid, challenge), headers=user_headers).json()
    assert info["ok"] and info["allowed"] is False
    resp = client.post("/api/oauth/authorize",
                       json={"params": auth_params(cid, challenge), "approve": True}, headers=user_headers)
    assert resp.status_code == 403


def test_demotion_cuts_oauth_access(client, admin_headers, repos, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "mcp_roles", "admin")
    other = accept(client, invite(client, admin_headers, "conecta@example.com", role="admin"))
    cid, tokens = connect(client, other)
    assert mcp(client, tokens["access_token"]).status_code == 200
    user = repos.users.get_by_email("conecta@example.com")
    assert client.patch(f"/api/admin/users/{user.id}", json={"role": "standard"}, headers=admin_headers).status_code == 200
    assert mcp(client, tokens["access_token"]).status_code == 401
    assert refresh(client, cid, tokens["refresh_token"]).json()["error"] == "invalid_grant"


# ── Sesiones web revocables (S11) ────────────────────────────────
def test_logout_everywhere(client, admin_headers):
    other_device = login(client, SEED_ADMIN, "seed-admin-password")
    resp = client.post("/api/auth/logout-all", headers=admin_headers)
    assert resp.status_code == 200
    fresh = {"Authorization": f"Bearer {resp.json()['access_token']}"}
    assert client.get("/api/auth/me", headers=fresh).status_code == 200
    assert client.get("/api/auth/me", headers=other_device).status_code == 401
    assert client.get("/api/auth/me", headers=admin_headers).status_code == 401


def test_role_change_and_admin_action_close_sessions(client, admin_headers, user_headers, repos):
    ana = repos.users.get_by_email("ana@example.com")
    assert client.patch(f"/api/admin/users/{ana.id}", json={"role": "pro"}, headers=admin_headers).status_code == 200
    assert client.get("/api/auth/me", headers=user_headers).status_code == 401

    again = login(client, "ana@example.com", "una-clave-larga")
    assert client.post(f"/api/admin/users/{ana.id}/revoke-sessions", headers=admin_headers).status_code == 204
    assert client.get("/api/auth/me", headers=again).status_code == 401


def test_password_reset_closes_sessions(client, user_headers, repos):
    from datetime import timedelta

    from app.models import PasswordResetToken, utcnow
    from app.security import hash_token

    ana = repos.users.get_by_email("ana@example.com")
    # En BD solo vive el hash del secreto del enlace.
    repos.reset_tokens.create(PasswordResetToken(token=hash_token("t0k3n"), user_id=ana.id, email=ana.email,
                                                 expires_at=utcnow() + timedelta(hours=1)))
    resp = client.post("/api/auth/reset-password",
                       json={"token": "t0k3n", "password": "otra-clave-larga", "captcha_token": "x"})
    assert resp.status_code == 200, resp.text
    assert client.get("/api/auth/me", headers=user_headers).status_code == 401


# ── Panel de admin: conexiones y auditoría (S17) ─────────────────
def test_admin_sees_and_revokes_connections_and_audit(client, admin_headers, repos):
    other = accept(client, invite(client, admin_headers, "audita@example.com", role="admin"))
    client.post("/api/tokens", json={"name": "cli"}, headers=other)
    _, tokens = connect(client, other)
    user = repos.users.get_by_email("audita@example.com")

    conns = client.get(f"/api/admin/users/{user.id}/connections", headers=admin_headers).json()
    assert [t["name"] for t in conns["tokens"]] == ["cli"]
    assert [g["client_name"] for g in conns["grants"]] == ["Cliente de prueba"]
    gid, tid = conns["grants"][0]["id"], conns["tokens"][0]["id"]
    assert client.delete(f"/api/admin/users/{user.id}/grants/{gid}", headers=admin_headers).status_code == 204
    assert client.delete(f"/api/admin/users/{user.id}/tokens/{tid}", headers=admin_headers).status_code == 204
    assert mcp(client, tokens["access_token"]).status_code == 401

    actions = [(e["action"], e["actor_email"]) for e in client.get("/api/admin/audit", headers=admin_headers).json()]
    assert actions[:2] == [("token.revoke", SEED_ADMIN), ("grant.revoke", SEED_ADMIN)]
    assert ("oauth.authorize", "audita@example.com") in actions
    assert ("token.create", "audita@example.com") in actions
    assert ("invitation.create", SEED_ADMIN) in actions


def test_standard_users_cannot_read_the_audit(client, user_headers):
    assert client.get("/api/admin/audit", headers=user_headers).status_code == 403

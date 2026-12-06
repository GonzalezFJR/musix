"""Servidor MCP (fase M1): tokens personales, permisos y herramientas de lectura.

Se habla con `/mcp` por HTTP con JSON-RPC a pelo (modo sin estado, respuestas JSON),
que es exactamente lo que envía un cliente MCP.
"""

from __future__ import annotations

import json
import shutil

import pytest
from fastapi.testclient import TestClient

from app import mcp_server
from app.main import app

from .conftest import accept, invite

ACCEPT = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="requiere Node (score-engine)")


@pytest.fixture
def client():
    """Con lifespan: el gestor de sesiones del MCP solo existe mientras la app corre."""
    mcp_server.limiter.reset()
    with TestClient(app) as c:
        yield c


def new_token(client, headers, **body) -> dict:
    resp = client.post("/api/tokens", json={"name": "test", **body}, headers=headers)
    assert resp.status_code == 201, resp.text
    return resp.json()


def rpc(client, token: str | None, method: str, params: dict | None = None):
    headers = dict(ACCEPT)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    return client.post("/mcp", json=body, headers=headers)


def call(client, token: str, tool: str, **arguments) -> tuple[bool, str]:
    """→ (ok, texto). `ok` es False si la herramienta devolvió `isError`."""
    resp = rpc(client, token, "tools/call", {"name": tool, "arguments": arguments})
    assert resp.status_code == 200, resp.text
    result = resp.json()["result"]
    return not result.get("isError", False), result["content"][0]["text"]


# ── Tokens personales ────────────────────────────────────────────
def test_tokens_are_shown_once_and_only_work_on_mcp(client, admin_headers):
    created = new_token(client, admin_headers, expires_in_days=30)
    secret = created["token"]
    assert secret.startswith("mu6_pat_") and created["prefix"] == secret[:12]
    assert created["mcp_url"] == "https://musix.test/mcp" and created["expires_at"]

    listed = client.get("/api/tokens", headers=admin_headers).json()
    assert [t["id"] for t in listed] == [created["id"]]
    assert "token" not in listed[0] and "token_hash" not in listed[0]

    # No es una sesión web: la API REST lo rechaza.
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {secret}"}).status_code == 401
    assert client.get("/api/auth/me", headers=admin_headers).json()["mcp"] is True

    assert client.delete(f"/api/tokens/{created['id']}", headers=admin_headers).status_code == 204
    assert client.get("/api/tokens", headers=admin_headers).json() == []
    assert rpc(client, secret, "tools/list").status_code == 401  # revocado: corta al instante


@pytest.fixture
def mcp_admin_only(monkeypatch):
    """MCP_ROLES=admin: lo que había antes de abrirlo a `standard`."""
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "mcp_roles", "admin")


def test_roles_outside_mcp_roles_have_no_access(client, user_headers, mcp_admin_only):
    assert client.get("/api/auth/me", headers=user_headers).json()["mcp"] is False
    assert client.post("/api/tokens", json={"name": "x"}, headers=user_headers).status_code == 403
    assert client.get("/api/tokens", headers=user_headers).status_code == 403


def test_standard_users_get_the_mcp_without_audio(client, user_headers):
    """`standard`: leer, escribir, ficheros de partitura; nada de audio."""
    from app.mcp_files import AUDIO_TOOLS

    assert client.get("/api/auth/me", headers=user_headers).json()["mcp"] is True
    created = new_token(client, user_headers, audio=True)  # pide audio: no se concede
    assert created["scopes"] == ["projects:read", "projects:write"]
    token = created["token"]
    names = {t["name"] for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
    assert not names & AUDIO_TOOLS and {"read_bars", "apply_score_ops", "export_project"} <= names
    assert len(names) == 19  # 26 menos las 7 de audio

    ok, _ = call(client, token, "create_project", title="Mía")
    assert ok
    ok, text = call(client, token, "render_audio", project_id="x")
    assert not ok
    ok, text = call(client, token, "create_upload_link", kind="audio", engine="probe")
    assert not ok and "audio:run" in text
    ok, _ = call(client, token, "create_upload_link", kind="score")
    assert ok


def test_token_limit_per_user(client, admin_headers, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "mcp_max_tokens_per_user", 2)
    new_token(client, admin_headers)
    new_token(client, admin_headers)
    assert client.post("/api/tokens", json={"name": "tercero"}, headers=admin_headers).status_code == 409


# ── Autenticación del endpoint ───────────────────────────────────
def test_mcp_requires_a_personal_token(client, admin_headers):
    anon = rpc(client, None, "tools/list")
    assert anon.status_code == 401
    assert "/.well-known/oauth-protected-resource/mcp" in anon.headers["www-authenticate"]

    meta = client.get("/.well-known/oauth-protected-resource/mcp")
    assert meta.status_code == 200 and meta.json()["resource"] == "https://musix.test/mcp"

    # Un JWT de sesión web no vale como credencial del MCP, ni un token inventado.
    session_jwt = admin_headers["Authorization"].split()[1]
    assert rpc(client, session_jwt, "tools/list").status_code == 401
    assert rpc(client, "mu6_pat_no-existe", "tools/list").status_code == 401


def test_access_follows_the_current_role(client, admin_headers, repos, mcp_admin_only):
    """Degradar a un admin corta su MCP aunque el token siga vivo."""
    other = accept(client, invite(client, admin_headers, "otro-admin@example.com", role="admin"))
    secret = new_token(client, other)["token"]
    assert rpc(client, secret, "tools/list").status_code == 200

    user = repos.users.get_by_email("otro-admin@example.com")
    user.role = "standard"
    repos.users.update(user)
    assert rpc(client, secret, "tools/list").status_code == 401


def test_expired_tokens_are_rejected(client, admin_headers, repos):
    from datetime import timedelta

    from app.models import utcnow

    created = new_token(client, admin_headers)
    admin = repos.users.get_by_email("seed-admin@example.com")
    record = repos.api_tokens.list_for_user(admin.id)[0]
    repos.api_tokens.delete(record)
    record.expires_at = utcnow() - timedelta(seconds=1)
    repos.api_tokens.create(record)
    assert rpc(client, created["token"], "tools/list").status_code == 401


# ── Herramientas ─────────────────────────────────────────────────
def test_initialize_and_tool_catalogue(client, admin_headers):
    secret = new_token(client, admin_headers, audio=True)["token"]  # catálogo completo
    init = rpc(
        client,
        secret,
        "initialize",
        {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}},
    )
    assert init.status_code == 200, init.text
    info = init.json()["result"]
    assert info["serverInfo"]["name"] == "Musix" and "read_bars" in info["instructions"]

    tools = {t["name"]: t for t in rpc(client, secret, "tools/list").json()["result"]["tools"]}
    read_only = {"list_projects", "get_project", "list_folders", "get_score_overview", "read_bars", "list_versions",
                 "get_upload", "export_project", "list_audio_engines", "get_audio_job", "list_audio_jobs",
                 "list_render_instruments", "show_score"}
    writes = {"create_project", "update_project", "move_project", "create_folder", "delete_project",
              "write_bars", "apply_score_ops", "restore_version", "create_upload_link", "import_from_url",
              "start_audio_job", "audio_job_to_project", "render_audio"}
    assert set(tools) == read_only | writes
    for name, tool in tools.items():
        assert tool["title"] and tool["description"]
        assert tool["annotations"]["readOnlyHint"] is (name in read_only)
    # Solo borrar es destructivo: lo demás se deshace con el historial.
    assert [n for n, t in tools.items() if t["annotations"]["destructiveHint"]] == ["delete_project"]
    assert tools["read_bars"]["inputSchema"]["required"] == ["project_id", "track"]


def test_library_tools_only_see_the_callers_projects(client, admin_headers, user_headers):
    secret = new_token(client, admin_headers)["token"]
    folder = client.post("/api/folders", json={"name": "Rock"}, headers=admin_headers).json()
    sub = client.post(
        "/api/folders", json={"name": "Directos", "parent_id": folder["id"]}, headers=admin_headers
    ).json()
    mine = client.post(
        "/api/projects",
        json={"title": "Mi Canción", "artist": "Yo", "folder_id": sub["id"]},
        headers=admin_headers,
    ).json()
    client.post("/api/projects", json={"title": "Otra"}, headers=admin_headers)
    theirs = client.post("/api/projects", json={"title": "Ajena"}, headers=user_headers).json()

    ok, text = call(client, secret, "list_projects")
    listing = json.loads(text)
    assert ok and listing["total"] == 2
    assert {p["title"] for p in listing["projects"]} == {"Mi Canción", "Otra"}

    ok, text = call(client, secret, "list_projects", query="canción")
    found = json.loads(text)["projects"]
    assert [p["id"] for p in found] == [mine["id"]] and found[0]["folder"] == "Rock/Directos"

    ok, text = call(client, secret, "list_projects", limit=1)
    assert json.loads(text)["next_offset"] == 1

    ok, text = call(client, secret, "list_folders")
    folders = {f["path"]: f["projects"] for f in json.loads(text)["folders"]}
    assert folders == {"Rock": 0, "Rock/Directos": 1}

    ok, text = call(client, secret, "get_project", project_id=mine["id"])
    assert ok and json.loads(text)["url"] == f"https://musix.test/projects/{mine['id']}"

    # Proyecto de otro usuario: no existe para quien llama.
    ok, text = call(client, secret, "get_project", project_id=theirs["id"])
    assert not ok and "not found" in text
    ok, text = call(client, secret, "get_score_overview", project_id=mine["id"])
    assert not ok and "no score" in text


@needs_node
def test_score_is_read_by_overview_and_bar_ranges(client, admin_headers):
    if client.get("/api/score/health", headers=admin_headers).json()["available"] is not True:
        pytest.skip("score-engine sin dependencias instaladas (npm install en apps/score-engine)")
    secret = new_token(client, admin_headers)["token"]
    pid = client.post("/api/projects", json={"title": "Riff"}, headers=admin_headers).json()["id"]
    new = client.post(
        f"/api/score/{pid}/new",
        json={"meta": {"title": "Riff", "tempo": 140, "tuning": [64, 59, 55, 50, 45, 40]}},
        headers=admin_headers,
    )
    assert new.status_code == 201, new.text
    ops = [{"op": "appendBar"} for _ in range(39)]
    for bar in range(4, 36):
        ops += [
            {"op": "addBeat", "track": 0, "bar": bar, "duration": "quarter", "notes": [{"string": 6, "fret": bar % 12}]}
            for _ in range(4)
        ]
    saved = client.post(
        f"/api/score/{pid}/ops", json={"ops": ops, "expected_etag": new.json()["etag"]}, headers=admin_headers
    )
    assert saved.status_code == 200, saved.text
    etag = saved.json()["etag"]

    ok, text = call(client, secret, "get_score_overview", project_id=pid)
    assert ok, text
    overview = json.loads(text)
    assert overview["etag"] == etag and overview["bars"] == 40
    assert overview["tracks"][0]["activeBars"] == [[4, 35]]
    assert overview["tempo"] == [{"bar": 0, "bpm": 140}]
    assert len(text) < 1500  # el resumen no lleva notas

    # Por defecto, 16 compases desde `from_bar`, con cabecera JSON + alphaTex.
    ok, text = call(client, secret, "read_bars", project_id=pid, track=0, from_bar=4)
    assert ok, text
    header, _, tex = text.partition("\n\n")
    head = json.loads(header)
    assert (head["from"], head["to"], head["nextFrom"], head["bars"]) == (4, 19, 20, 40)
    assert head["etag"] == etag and head["context"]["tempo"] == 140
    assert "// bar 4\n" in tex and "// bar 19\n" in tex and "// bar 20" not in tex
    assert "4.1.4" in tex  # traste 4, cuerda 1 (alphaTex numera desde la aguda), negra

    ok, text = call(client, secret, "read_bars", project_id=pid, track=0, from_bar=38, to_bar=99, format="ir")
    body = json.loads(text)
    assert ok and (body["from"], body["to"]) == (38, 39) and "nextFrom" not in body
    assert [b["index"] for b in body["content"]["bars"]] == [38, 39]

    ok, text = call(client, secret, "read_bars", project_id=pid, track=3)
    assert not ok and "pista 3" in text
    ok, text = call(client, secret, "read_bars", project_id=pid, track=0, from_bar=400)
    assert not ok and "compás 400" in text


# ── Límite y registro ────────────────────────────────────────────
def test_calls_are_rate_limited_and_logged(client, admin_headers, user_headers, monkeypatch):
    from app.services.ratelimit import RateLimiter

    monkeypatch.setattr(mcp_server, "limiter", RateLimiter(2, 60))
    secret = new_token(client, admin_headers)["token"]
    assert call(client, secret, "list_projects")[0]
    assert call(client, secret, "get_project", project_id="nope")[0] is False
    ok, text = call(client, secret, "list_folders")
    assert not ok and "Rate limit" in text

    log = client.get("/api/admin/mcp-calls", headers=admin_headers).json()
    assert [(c["tool"], c["ok"]) for c in log] == [
        ("list_folders", False),
        ("get_project", False),
        ("list_projects", True),
    ]
    assert log[2]["email"] == "seed-admin@example.com" and log[2]["token_name"] == "test"
    assert log[2]["chars"] > 0 and "not found" in log[1]["error"]
    assert client.get("/api/admin/mcp-calls", headers=user_headers).status_code == 403


def test_deleting_a_user_revokes_their_tokens(client, admin_headers, repos):
    other = accept(client, invite(client, admin_headers, "temporal@example.com", role="admin"))
    secret = new_token(client, other)["token"]
    user = repos.users.get_by_email("temporal@example.com")
    assert client.delete(f"/api/admin/users/{user.id}", headers=admin_headers).status_code == 204
    assert repos.api_tokens.list_for_user(user.id) == []
    assert rpc(client, secret, "tools/list").status_code == 401

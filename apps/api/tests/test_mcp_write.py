"""Servidor MCP (fase M3): escritura con ETag obligatorio, historial y papelera.

"Hecho cuando" de M3: un cliente escribe compases en una pista, el usuario los ve en
el editor y puede deshacerlos con `restore_version`.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app import mcp_server
from app.main import app

from .test_mcp import call, needs_node, new_token

GUITAR = ["E4", "B3", "G3", "D3", "A2", "E2"]


@pytest.fixture
def client():
    mcp_server.limiter.reset()
    mcp_server.write_limiter.reset()
    with TestClient(app) as c:
        yield c


def ok_json(result: tuple[bool, str]) -> dict:
    ok, text = result
    assert ok, text
    return json.loads(text)


def read(client, token, pid, track=0, from_bar=0, to_bar=None) -> tuple[dict, str]:
    ok, text = call(client, token, "read_bars", project_id=pid, track=track, from_bar=from_bar,
                    **({"to_bar": to_bar} if to_bar is not None else {}))
    assert ok, text
    header, _, content = text.partition("\n\n")
    return json.loads(header), content


@needs_node
def test_write_bars_shows_in_the_editor_and_can_be_undone(client, admin_headers):
    token = new_token(client, admin_headers, name="Claude test")["token"]
    created = ok_json(call(client, token, "create_project", title="Riff", midi_program=25, tuning=GUITAR))
    pid, etag0 = created["project_id"], created["etag"]
    assert created["url"].endswith(f"/projects/{pid}")

    # Dos compases desde alphaTex sin cabecera: la pista pone afinación y pentagrama.
    tex = "3.6.4 5.6.4 3.6.4 0.6.4 |\n5.5.2 3.5.2"
    written = ok_json(call(client, token, "write_bars", project_id=pid, track=0, from_bar=0,
                           alphatex=tex, expected_etag=etag0))
    assert written["changedBars"] == [0, 1] and written["addedBars"] == 1
    assert written["notes"] == {"0": 4, "1": 2} and written["etag"] != etag0
    etag1 = written["etag"]

    header, content = read(client, token, pid)
    assert header["etag"] == etag1 and header["bars"] == 2
    assert "3.6.4" in content and "5.5.2" in content

    # El editor (sesión web) ve lo mismo, y sabe que el cambio vino del MCP.
    editor = client.get(f"/api/projects/{pid}", headers=admin_headers).json()
    assert editor["etag"] == etag1 and len(editor["score"]["masterbars"]) == 2
    state = client.get(f"/api/projects/{pid}/state", headers=admin_headers).json()
    assert state["last_source"] == "mcp" and "write_bars: pista 1, compases 1–2" in state["last_label"]
    assert "Claude test" in state["last_label"]

    # Escribir de nuevo lo leído no cambia nada (ni deja versión).
    same = ok_json(call(client, token, "write_bars", project_id=pid, track=0, from_bar=0, to_bar=1,
                        alphatex=content, expected_etag=etag1))
    assert same["unchanged"] and same["etag"] == etag1

    history = ok_json(call(client, token, "list_versions", project_id=pid))
    assert [v["source"] for v in history["versions"]] == ["mcp", "mcp"]
    assert history["versions"][0]["current"] and history["etag"] == etag1

    # Deshacer: volver a la versión de create_project.
    first = history["versions"][-1]["id"]
    restored = ok_json(call(client, token, "restore_version", project_id=pid, version_id=first,
                            expected_etag=etag1))
    assert restored["etag"] == etag0
    assert ok_json(call(client, token, "get_score_overview", project_id=pid))["bars"] == 1
    assert client.get(f"/api/projects/{pid}", headers=admin_headers).json()["etag"] == etag0


@needs_node
def test_writes_require_the_current_etag(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    created = ok_json(call(client, token, "create_project", title="E", tuning=GUITAR))
    pid, etag = created["project_id"], created["etag"]

    ok, text = call(client, token, "write_bars", project_id=pid, track=0, from_bar=0, alphatex="0.6.1")
    assert not ok and "expected_etag" in text

    # El usuario guarda en el editor entretanto: la escritura con el etag viejo no pisa nada.
    score = client.get(f"/api/projects/{pid}", headers=admin_headers).json()["score"]
    score["title"] = "Editado a mano"
    saved = client.patch(f"/api/projects/{pid}", json={"score": score, "expected_etag": etag}, headers=admin_headers)
    assert saved.status_code == 200
    ok, text = call(client, token, "write_bars", project_id=pid, track=0, from_bar=0, alphatex="0.6.1",
                    expected_etag=etag)
    assert not ok and "changed since you read it" in text
    ok, text = call(client, token, "apply_score_ops", project_id=pid, ops=[{"op": "appendBar"}],
                    expected_etag=etag)
    assert not ok and "changed since you read it" in text

    # Y al revés: el editor con un etag anterior a la escritura del MCP recibe 409.
    fresh = saved.json()["etag"]
    ok_json(call(client, token, "write_bars", project_id=pid, track=0, from_bar=0, alphatex="0.6.1",
                 expected_etag=fresh))
    stale = client.patch(f"/api/projects/{pid}", json={"score": score, "expected_etag": fresh}, headers=admin_headers)
    assert stale.status_code == 409


@needs_node
def test_apply_score_ops_returns_only_what_it_touched(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    created = ok_json(call(client, token, "create_project", title="Ops", tuning=GUITAR))
    pid, etag = created["project_id"], created["etag"]

    grown = ok_json(call(client, token, "apply_score_ops", project_id=pid, expected_etag=etag,
                         ops=[{"op": "appendBar"}, {"op": "setBarSection", "index": 1, "text": "Coro"}]))
    assert grown["structure"] is True and grown["bars"] == 2 and grown["results"][0] == {"bar": 1}
    assert grown["preview"] == []

    # Cuerda 6 = la más grave, como en alphaTex.
    notes = ok_json(call(client, token, "apply_score_ops", project_id=pid, expected_etag=grown["etag"], ops=[
        {"op": "addBeat", "track": 0, "bar": 1, "duration": "half", "notes": [{"string": 6, "fret": 3}]},
        {"op": "addBeat", "track": 0, "bar": 1, "duration": "half", "rest": True},
    ]))
    assert notes["ranges"] == [{"track": 0, "from": 1, "to": 1}] and notes["structure"] is False
    assert notes["preview"][0]["from"] == 1 and "3.6.2" in notes["preview"][0]["content"]
    ir = json.loads(call(client, token, "read_bars", project_id=pid, track=0, from_bar=1, to_bar=1,
                         format="ir")[1])
    assert ir["content"]["bars"][0]["voices"][0][0]["notes"][0]["string"] == 6

    ok, text = call(client, token, "apply_score_ops", project_id=pid, expected_etag=notes["etag"],
                    ops=[{"op": "addBeat", "track": 0, "bar": 9}])
    assert not ok and "op 0 (addBeat)" in text and "compás 9" in text


@needs_node
def test_writes_on_an_empty_project_start_a_score(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    pid = client.post("/api/projects", json={"title": "Vacío"}, headers=admin_headers).json()["id"]
    written = ok_json(call(client, token, "write_bars", project_id=pid, track=0, from_bar=0, alphatex="C4.4 D4.4 E4.2"))
    assert written["notes"] == {"0": 3}
    assert client.get(f"/api/projects/{pid}", headers=admin_headers).json()["has_score"] is True


def test_read_only_tokens_cannot_write(client, admin_headers):
    token = new_token(client, admin_headers, write=False)
    assert token["scopes"] == ["projects:read"]
    ok, text = call(client, token["token"], "create_folder", name="X")
    assert not ok and "projects:write" in text
    ok, _ = call(client, token["token"], "list_projects")
    assert ok


def test_library_tools(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    folder = ok_json(call(client, token, "create_folder", name="Ideas"))
    sub = ok_json(call(client, token, "create_folder", name="Riffs", parent_id=folder["id"]))
    assert sub["path"] == "Ideas/Riffs"
    ok, text = call(client, token, "create_folder", name="X", parent_id="nope")
    assert not ok and "not found" in text

    pid = client.post("/api/projects", json={"title": "Viejo"}, headers=admin_headers).json()["id"]
    moved = ok_json(call(client, token, "move_project", project_id=pid, folder_id=sub["id"]))
    assert moved["folder"] == "Ideas/Riffs"
    renamed = ok_json(call(client, token, "update_project", project_id=pid, title="Nuevo", artist="Yo"))
    assert renamed["title"] == "Nuevo" and renamed["artist"] == "Yo"
    assert ok_json(call(client, token, "move_project", project_id=pid)).get("folder") is None

    trashed = ok_json(call(client, token, "delete_project", project_id=pid))
    assert trashed["trashed"] and trashed["restorable_days"] == 30
    assert ok_json(call(client, token, "list_projects"))["total"] == 0
    assert [p["id"] for p in client.get("/api/projects/trash", headers=admin_headers).json()] == [pid]
    ok, text = call(client, token, "get_project", project_id=pid)
    assert not ok and "not found" in text

    audit = client.get("/api/admin/audit", headers=admin_headers).json()
    assert any(e["action"] == "mcp.project.delete" and e["target"] == pid for e in audit)


def test_write_limit_per_hour(client, admin_headers, monkeypatch):
    token = new_token(client, admin_headers)["token"]
    monkeypatch.setattr(mcp_server, "write_limiter", mcp_server.RateLimiter(2, 3600))
    assert call(client, token, "create_folder", name="a")[0]
    assert call(client, token, "create_folder", name="b")[0]
    ok, text = call(client, token, "create_folder", name="c")
    assert not ok and "Write limit" in text
    assert call(client, token, "list_folders")[0]  # leer sigue funcionando

import json
"""Proyectos: CRUD, aislamiento entre usuarios y bloqueo optimista (ETag)."""

import shutil

import pytest

from .conftest import accept, invite

SCORE_A = {"name": "A", "tracks": [], "masterbars": []}
SCORE_B = {"name": "B", "tracks": [], "masterbars": []}


def test_project_crud_and_isolation(client, user_headers, admin_headers):
    created = client.post("/api/projects", json={"title": "Mi tema"}, headers=user_headers)
    assert created.status_code == 201
    pid = created.json()["id"]
    assert created.json()["etag"] is None

    assert [p["id"] for p in client.get("/api/projects", headers=user_headers).json()] == [pid]
    # Otro usuario (aunque sea admin) no ve ni toca proyectos ajenos por esta API.
    assert client.get("/api/projects", headers=admin_headers).json() == []
    assert client.get(f"/api/projects/{pid}", headers=admin_headers).status_code == 404
    assert client.patch(f"/api/projects/{pid}", json={"title": "x"}, headers=admin_headers).status_code == 404

    assert client.delete(f"/api/projects/{pid}", headers=user_headers).status_code == 204
    assert client.get(f"/api/projects/{pid}", headers=user_headers).status_code == 404


def test_save_returns_etag_without_echoing_the_score(client, user_headers):
    pid = client.post("/api/projects", json={"title": "T"}, headers=user_headers).json()["id"]
    saved = client.patch(f"/api/projects/{pid}", json={"score": SCORE_A}, headers=user_headers)
    assert saved.status_code == 200
    body = saved.json()
    assert body["has_score"] is True and body["etag"] and "score" not in body

    loaded = client.get(f"/api/projects/{pid}", headers=user_headers).json()
    assert loaded["score"] == SCORE_A and loaded["etag"] == body["etag"]


def test_stale_save_is_rejected_with_409(client, user_headers):
    pid = client.post("/api/projects", json={"title": "T"}, headers=user_headers).json()["id"]
    first = client.patch(f"/api/projects/{pid}", json={"score": SCORE_A}, headers=user_headers).json()

    # Dos pestañas parten de la misma versión; la segunda en guardar llega tarde.
    ok = client.patch(
        f"/api/projects/{pid}",
        json={"score": SCORE_B, "expected_etag": first["etag"]},
        headers=user_headers,
    )
    assert ok.status_code == 200 and ok.json()["etag"] != first["etag"]
    stale = client.patch(
        f"/api/projects/{pid}",
        json={"score": SCORE_A, "expected_etag": first["etag"]},
        headers=user_headers,
    )
    assert stale.status_code == 409
    assert client.get(f"/api/projects/{pid}", headers=user_headers).json()["score"] == SCORE_B

    # Cambiar solo metadatos no exige ETag, y sin `expected_etag` se sobrescribe a propósito.
    assert client.patch(f"/api/projects/{pid}", json={"title": "Nuevo"}, headers=user_headers).status_code == 200
    assert client.patch(f"/api/projects/{pid}", json={"score": SCORE_A}, headers=user_headers).status_code == 200


def test_folders_belong_to_their_owner(client, user_headers, admin_headers):
    folder = client.post("/api/folders", json={"name": "Rock"}, headers=user_headers).json()
    assert client.get("/api/folders", headers=admin_headers).json() == []
    other = accept(client, invite(client, admin_headers, "luis@example.com"))
    pid = client.post("/api/projects", json={"title": "T"}, headers=other).json()["id"]
    moved = client.patch(f"/api/projects/{pid}", json={"folder_id": folder["id"]}, headers=other)
    assert moved.status_code == 404


@pytest.mark.skipif(shutil.which("node") is None, reason="requiere Node para el sidecar score-engine")
def test_score_api_and_editor_share_the_etag(client, admin_headers):
    """La Score API (sidecar AlphaTab) y el guardado del editor ven el mismo ETag."""
    if client.get("/api/score/health", headers=admin_headers).json()["available"] is not True:
        pytest.skip("score-engine sin dependencias instaladas (npm install en apps/score-engine)")
    pid = client.post("/api/projects", json={"title": "T"}, headers=admin_headers).json()["id"]
    new = client.post(f"/api/score/{pid}/new", json={"meta": {"title": "T"}}, headers=admin_headers)
    assert new.status_code == 201, new.text
    etag = new.json()["etag"]
    assert client.get(f"/api/projects/{pid}", headers=admin_headers).json()["etag"] == etag

    ops = client.post(
        f"/api/score/{pid}/ops",
        json={"ops": [{"op": "appendBar"}], "expected_etag": etag},
        headers=admin_headers,
    )
    assert ops.status_code == 200, ops.text
    assert len(ops.json()["ir"]["tracks"][0]["bars"]) == 2
    assert ops.json()["etag"] != etag

    # El editor aún tiene la versión anterior: su guardado no debe pisar la edición.
    stale = client.patch(
        f"/api/projects/{pid}", json={"score": SCORE_A, "expected_etag": etag}, headers=admin_headers
    )
    assert stale.status_code == 409


@pytest.mark.skipif(shutil.which("node") is None, reason="requiere Node (score-engine)")
def test_import_a_score_file_into_a_new_project(client, user_headers, admin_headers):
    """Soltar un fichero en la portada: el servidor lo convierte y crea el proyecto."""
    folder = client.post("/api/folders", json={"name": "Temas"}, headers=user_headers).json()
    tex = b'\\title "Riff importado"\n.\n3.6.4 5.6.4 3.6.4 0.6.4 | 5.5.2 3.5.2'
    resp = client.post("/api/projects/import", headers=user_headers,
                       files={"file": ("riff.atex", tex)}, data={"folder_id": folder["id"]})
    assert resp.status_code == 201, resp.text
    project = resp.json()
    assert project["title"] == "Riff importado" and project["folder_id"] == folder["id"]
    assert project["has_score"] and project["etag"] and project["score"]["tracks"]
    assert project["original_filename"] == "riff.atex"

    # Un .mu6 exportado se vuelve a importar tal cual (sin fichero original).
    mu6 = json.dumps({"format": "musix", "version": 1, "score": project["score"]}).encode()
    again = client.post("/api/projects/import", headers=user_headers, files={"file": ("copia.mu6", mu6)})
    assert again.status_code == 201 and again.json()["score"]["tracks"]

    bad = client.post("/api/projects/import", headers=user_headers, files={"file": ("x.pdf", b"%PDF")})
    assert bad.status_code == 415
    broken = client.post("/api/projects/import", headers=user_headers, files={"file": ("roto.gp", b"no es gp")})
    assert broken.status_code == 400
    other = client.post("/api/projects/import", headers=admin_headers,
                        files={"file": ("riff.atex", tex)}, data={"folder_id": folder["id"]})
    assert other.status_code == 404  # carpeta de otro usuario

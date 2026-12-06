"""Historial de versiones, papelera, escritura condicional y compresión del `.mu6`."""

from __future__ import annotations

import gzip
import hashlib
import json
from datetime import timedelta

import pytest

from app import storage
from app.config import get_settings
from app.models import utcnow
from app.services import score_store
from app.storage import PreconditionFailed, get_storage, score_key, version_key

SCORE_A = {"name": "A", "tracks": [], "masterbars": []}
SCORE_B = {"name": "B", "tracks": [], "masterbars": []}
SCORE_C = {"name": "C", "tracks": [], "masterbars": []}


def new_project(client, headers, title="T") -> str:
    return client.post("/api/projects", json={"title": title}, headers=headers).json()["id"]


def save(client, headers, pid, score, etag=None):
    body = {"score": score}
    if etag is not None:
        body["expected_etag"] = etag
    return client.patch(f"/api/projects/{pid}", json=body, headers=headers)


def versions(client, headers, pid) -> list[dict]:
    resp = client.get(f"/api/projects/{pid}/versions", headers=headers)
    assert resp.status_code == 200, resp.text
    return resp.json()


@pytest.fixture
def no_coalesce(monkeypatch):
    monkeypatch.setattr(score_store, "EDITOR_COALESCE", timedelta(0))


# ── Almacenamiento ───────────────────────────────────────────────
def test_score_is_stored_gzipped_and_legacy_files_still_load(client, user_headers, repos):
    pid = new_project(client, user_headers)
    etag = save(client, user_headers, pid, SCORE_A).json()["etag"]
    project = repos.projects.get_owned(pid, next(u.id for u in [repos.users.get_by_email("ana@example.com")]))
    blob = get_storage().get(score_key(project.owner_id, pid))
    assert blob[:2] == b"\x1f\x8b" and json.loads(gzip.decompress(blob)) == SCORE_A

    # Un `.mu6` guardado antes de comprimir (JSON tal cual) se sigue leyendo, con el mismo ETag.
    raw = json.dumps(SCORE_A, separators=(",", ":")).encode()
    get_storage().put(score_key(project.owner_id, pid), raw)
    loaded = client.get(f"/api/projects/{pid}", headers=user_headers).json()
    assert loaded["score"] == SCORE_A and loaded["etag"] == etag


def test_conditional_put_is_compare_and_swap():
    store = get_storage()
    store.put("x/k", b"one")
    store.put_if("x/k", b"two", previous=b"one")
    assert store.get("x/k") == b"two"
    with pytest.raises(PreconditionFailed):
        store.put_if("x/k", b"three", previous=b"one")
    with pytest.raises(PreconditionFailed):
        store.put_if("x/missing", b"z", previous=b"")
    assert store.get("x/k") == b"two"


def test_conditional_put_on_s3_uses_if_match():
    moto = pytest.importorskip("moto")
    import boto3

    from app.storage.caching import CachingStorage
    from app.storage.local import LocalStorage
    from app.storage.s3 import S3Storage

    with moto.mock_aws():
        boto3.client("s3", region_name="us-east-1").create_bucket(Bucket="musix-test")
        s3 = S3Storage("musix-test", region="us-east-1")
        cached = CachingStorage(s3, LocalStorage(get_settings().files_dir / "s3cache"))
        cached.put("k", b"one")
        cached.put_if("k", b"two", previous=b"one")
        assert s3.get("k") == b"two"
        # Otro proceso escribió en S3: la caché local se queda vieja y el If-Match falla.
        s3.put("k", b"other")
        with pytest.raises(PreconditionFailed):
            cached.put_if("k", b"mine", previous=b"two")
        assert cached.get("k") == b"other"  # la copia desfasada se descartó
        with pytest.raises(PreconditionFailed):
            s3.put_if("nope", b"x", previous=b"")


def test_s3_put_if_survives_a_non_md5_etag(monkeypatch):
    """Con otro esquema de ETag (KMS, multipart) el primer If-Match falla aunque el
    contenido coincida: se relee y se reintenta con el ETag real."""
    moto = pytest.importorskip("moto")
    import boto3

    from app.storage.s3 import S3Storage

    with moto.mock_aws():
        boto3.client("s3", region_name="us-east-1").create_bucket(Bucket="musix-test")
        s3 = S3Storage("musix-test", region="us-east-1")
        s3.put("k", b"one")
        real = s3._client.put_object
        calls = []

        def put_object(**kwargs):
            if "IfMatch" in kwargs and not calls:
                calls.append(kwargs["IfMatch"])
                kwargs["IfMatch"] = '"' + hashlib.md5(b"something else").hexdigest() + '"'
            return real(**kwargs)

        monkeypatch.setattr(s3._client, "put_object", put_object)
        s3.put_if("k", b"two", previous=b"one")
        assert calls and s3.get("k") == b"two"


def test_stale_expected_version_never_overwrites(client, user_headers, repos):
    pid = new_project(client, user_headers)
    save(client, user_headers, pid, SCORE_A)
    project = repos.projects.get_owned(pid, repos.users.get_by_email("ana@example.com").id)
    read = score_store.load(project)
    save(client, user_headers, pid, SCORE_B)  # otro cliente guarda entretanto
    with pytest.raises(score_store.ScoreConflict):
        score_store.save(project, SCORE_C, repos=repos, source="api", expected=read)
    assert json.loads(score_store.load(project).raw) == SCORE_B


# ── Historial ────────────────────────────────────────────────────
def test_editor_saves_coalesce_into_one_version(client, user_headers):
    pid = new_project(client, user_headers)
    first = save(client, user_headers, pid, SCORE_A).json()["etag"]
    second = save(client, user_headers, pid, SCORE_B, first).json()["etag"]
    history = versions(client, user_headers, pid)
    assert len(history) == 1
    assert history[0]["source"] == "editor" and history[0]["etag"] == second and history[0]["current"]


def test_versions_can_be_restored_and_the_restore_undone(client, user_headers, no_coalesce):
    pid = new_project(client, user_headers)
    a = save(client, user_headers, pid, SCORE_A).json()["etag"]
    b = save(client, user_headers, pid, SCORE_B, a).json()["etag"]
    history = versions(client, user_headers, pid)
    assert [v["etag"] for v in history] == [b, a] and history[0]["current"]

    # Restaurar exige estar al día si se manda el ETag.
    url = f"/api/projects/{pid}/versions/{history[1]['id']}/restore"
    assert client.post(url, json={"expected_etag": "viejo"}, headers=user_headers).status_code == 409
    restored = client.post(url, json={"expected_etag": b}, headers=user_headers)
    assert restored.status_code == 200 and restored.json()["etag"] == a
    assert client.get(f"/api/projects/{pid}", headers=user_headers).json()["score"] == SCORE_A

    history = versions(client, user_headers, pid)
    assert [v["source"] for v in history] == ["restore", "editor", "editor"]
    assert history[0]["current"] and "Restaurada" in history[0]["label"]
    # Y deshacer la restauración es restaurar la anterior.
    undo = client.post(f"/api/projects/{pid}/versions/{history[1]['id']}/restore", json={}, headers=user_headers)
    assert undo.json()["etag"] == b

    # El estado ligero (aviso de recarga del editor) cuenta de dónde vino el cambio.
    state = client.get(f"/api/projects/{pid}/state", headers=user_headers).json()
    assert state["etag"] == b and state["last_source"] == "restore"


def test_first_write_keeps_the_state_from_before_history(client, user_headers, repos):
    """Proyectos guardados antes de existir el historial: su estado se conserva."""
    pid = new_project(client, user_headers)
    owner = repos.users.get_by_email("ana@example.com").id
    project = repos.projects.get_owned(pid, owner)
    get_storage().put(score_key(owner, pid), json.dumps(SCORE_A).encode())
    project.has_score = True
    repos.projects.update(project)

    save(client, user_headers, pid, SCORE_B)
    history = versions(client, user_headers, pid)
    assert [v["source"] for v in history] == ["editor", "previous"]
    restore = client.post(f"/api/projects/{pid}/versions/{history[1]['id']}/restore", json={}, headers=user_headers)
    assert restore.status_code == 200
    assert client.get(f"/api/projects/{pid}", headers=user_headers).json()["score"] == SCORE_A


def test_history_keeps_the_last_versions_only(client, user_headers, repos, no_coalesce, monkeypatch):
    monkeypatch.setattr(score_store, "VERSIONS_KEEP", 3)
    pid = new_project(client, user_headers)
    etag = None
    for i in range(5):
        etag = save(client, user_headers, pid, {**SCORE_A, "name": f"v{i}"}, etag).json()["etag"]
    history = versions(client, user_headers, pid)
    assert len(history) == 3
    owner = repos.users.get_by_email("ana@example.com").id
    files = list((get_settings().files_dir / f"users/{owner}/projects/{pid}/versions").iterdir())
    assert sorted(f.name for f in files) == sorted(f"{v['id']}.mu6.gz" for v in history)


def test_versions_are_private(client, user_headers, admin_headers):
    pid = new_project(client, user_headers)
    save(client, user_headers, pid, SCORE_A)
    assert client.get(f"/api/projects/{pid}/versions", headers=admin_headers).status_code == 404
    assert client.get(f"/api/projects/{pid}/state", headers=admin_headers).status_code == 404


def test_editor_rejects_payloads_that_are_not_scores(client, user_headers):
    pid = new_project(client, user_headers)
    resp = client.patch(f"/api/projects/{pid}", json={"score": {"hola": 1}}, headers=user_headers)
    assert resp.status_code == 400


# ── Papelera ─────────────────────────────────────────────────────
def test_deleted_projects_go_to_the_trash_and_come_back(client, user_headers):
    folder = client.post("/api/folders", json={"name": "F"}, headers=user_headers).json()["id"]
    pid = client.post("/api/projects", json={"title": "T", "folder_id": folder}, headers=user_headers).json()["id"]
    save(client, user_headers, pid, SCORE_A)

    assert client.delete(f"/api/projects/{pid}", headers=user_headers).status_code == 204
    assert client.get("/api/projects", headers=user_headers).json() == []
    assert client.get(f"/api/projects/{pid}", headers=user_headers).status_code == 404
    trash = client.get("/api/projects/trash", headers=user_headers).json()
    assert [p["id"] for p in trash] == [pid] and trash[0]["purge_at"] > trash[0]["deleted_at"]

    # Su carpeta desaparece mientras está en la papelera → vuelve a la raíz.
    assert client.delete(f"/api/folders/{folder}", headers=user_headers).status_code == 204
    back = client.post(f"/api/projects/{pid}/restore", headers=user_headers)
    assert back.status_code == 200 and back.json()["folder_id"] is None
    assert client.get(f"/api/projects/{pid}", headers=user_headers).json()["score"] == SCORE_A
    assert client.get("/api/projects/trash", headers=user_headers).json() == []
    assert client.post(f"/api/projects/{pid}/restore", headers=user_headers).status_code == 404


def test_purge_removes_files_and_history(client, user_headers, repos):
    pid = new_project(client, user_headers)
    save(client, user_headers, pid, SCORE_A)
    owner = repos.users.get_by_email("ana@example.com").id
    project_dir = get_settings().files_dir / f"users/{owner}/projects/{pid}"
    assert project_dir.exists()

    # Solo se purga lo que está en la papelera.
    assert client.delete(f"/api/projects/{pid}/purge", headers=user_headers).status_code == 404
    client.delete(f"/api/projects/{pid}", headers=user_headers)
    assert client.delete(f"/api/projects/{pid}/purge", headers=user_headers).status_code == 204
    assert not project_dir.exists()
    assert repos.versions.list_for_project(pid) == []
    assert repos.projects.get_owned(pid, owner, include_deleted=True) is None


def test_trash_expires(client, user_headers, repos, monkeypatch):
    pid = new_project(client, user_headers)
    client.delete(f"/api/projects/{pid}", headers=user_headers)
    owner = repos.users.get_by_email("ana@example.com").id
    project = repos.projects.get_owned(pid, owner, include_deleted=True)
    project.deleted_at = utcnow() - timedelta(days=get_settings().trash_days + 1)
    repos.projects.update(project)
    assert client.get("/api/projects/trash", headers=user_headers).json() == []
    assert repos.projects.get_owned(pid, owner, include_deleted=True) is None


def test_version_files_live_under_the_project(repos):
    assert version_key("u", "p", "v") == "users/u/projects/p/versions/v.mu6.gz"
    assert storage.project_prefix("u", "p") == "users/u/projects/p"

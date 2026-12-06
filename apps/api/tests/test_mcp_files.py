"""MCP fase M4: importar/exportar por enlace firmado, trabajos de audio y render.

"Hecho cuando" de M4: "transcribe este mp3 y conviértelo en proyecto" funciona de
principio a fin desde un cliente MCP (aquí, con el engine `probe` y un trabajo de
transcripción simulado, porque Basic Pitch no está en el entorno de test).
"""

from __future__ import annotations

import io
import json
import math
import struct
import wave
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient

from app import mcp_server
from app.audio.runner import run_job
from app.main import app
from app.models import AudioJob
from app.services import fetch, transfer
from app.storage import audio_output_key, get_storage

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


def path(url: str) -> str:
    return urlsplit(url).path


def wav_bytes(seconds: float = 0.5) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        frames = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 8000)))
                          for i in range(int(8000 * seconds)))
        w.writeframes(frames)
    return buf.getvalue()


def riff(client, token) -> tuple[str, str]:
    created = ok_json(call(client, token, "create_project", title="Riff", tuning=GUITAR))
    written = ok_json(call(client, token, "write_bars", project_id=created["project_id"], track=0, from_bar=0,
                           alphatex="3.6.4 5.6.4 3.6.4 0.6.4 | 5.5.2 3.5.2", expected_etag=created["etag"]))
    return created["project_id"], written["etag"]


def download(client, url: str):
    resp = client.get(path(url))
    assert resp.status_code == 200, resp.text
    return resp


@needs_node
def test_export_formats_and_reimport_through_an_upload_link(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    pid, _ = riff(client, token)

    links = {fmt: ok_json(call(client, token, "export_project", project_id=pid, format=fmt))
             for fmt in ("gp", "musescore", "midi", "alphatex", "mu6")}
    files = {fmt: download(client, link["download_url"]) for fmt, link in links.items()}
    assert files["gp"].content[:2] == b"PK" and files["musescore"].content[:2] == b"PK"
    assert files["midi"].content[:4] == b"MThd"
    assert "3.6" in files["alphatex"].text
    assert json.loads(files["mu6"].content)["format"] == "musix"
    assert links["gp"]["filename"] == "Riff.gp"
    assert 'filename="Riff.gp"' in files["gp"].headers["content-disposition"]

    # El GP exportado vuelve a entrar como proyecto nuevo por un enlace de subida.
    link = ok_json(call(client, token, "create_upload_link", kind="score", title="Copia"))
    assert link["page_url"].startswith("https://musix.test/upload/")
    info = client.get(path(link["upload_url"])).json()
    assert info["purpose"] == "score" and info["status"] == "pending" and ".gp" in info["accept"]
    assert ok_json(call(client, token, "get_upload", upload_id=link["upload_id"]))["status"] == "pending"

    up = client.post(path(link["upload_url"]), files={"file": ("riff.gp", files["gp"].content)})
    assert up.status_code == 200, up.text
    new_pid = up.json()["result"]["project_id"]
    done = ok_json(call(client, token, "get_upload", upload_id=link["upload_id"]))
    assert done["status"] == "done" and done["result"]["project_id"] == new_pid

    overview = ok_json(call(client, token, "get_score_overview", project_id=new_pid))
    assert overview["bars"] == 2
    project = client.get(f"/api/projects/{new_pid}", headers=admin_headers).json()
    assert project["title"] == "Copia" and project["original_filename"] == "riff.gp"
    versions = client.get(f"/api/projects/{new_pid}/versions", headers=admin_headers).json()
    assert versions[0]["source"] == "import"

    # Un solo uso.
    again = client.post(path(link["upload_url"]), files={"file": ("riff.gp", files["gp"].content)})
    assert again.status_code == 409

    # El .mu6 (sin pérdidas) y el alphaTex también entran, este por PUT con curl -T.
    for fmt, name in (("mu6", "riff.mu6"), ("alphatex", "riff.atex")):
        link = ok_json(call(client, token, "create_upload_link", kind="score"))
        resp = client.put(path(link["upload_url"]) + f"?filename={name}", content=files[fmt].content)
        assert resp.status_code == 200, resp.text
        assert ok_json(call(client, token, "get_score_overview",
                            project_id=resp.json()["result"]["project_id"]))["bars"] == 2


@needs_node
def test_a_failed_upload_keeps_the_link_usable(client, admin_headers):
    token = new_token(client, admin_headers)["token"]
    link = ok_json(call(client, token, "create_upload_link", kind="score"))
    bad = client.post(path(link["upload_url"]), files={"file": ("roto.gp", b"esto no es un gp")})
    assert bad.status_code == 400
    state = ok_json(call(client, token, "get_upload", upload_id=link["upload_id"]))
    assert state["status"] == "pending" and "No se pudo leer" in state["error"]
    wrong = client.post(path(link["upload_url"]), files={"file": ("nota.txt", b"hola")})
    assert wrong.status_code == 400 and "Formato no soportado" in wrong.json()["detail"]

    # MIDI: pasa por la cuantización propia.
    pid, _ = riff(client, token)
    midi = download(client, ok_json(call(client, token, "export_project", project_id=pid, format="midi"))["download_url"])
    ok = client.post(path(link["upload_url"]), files={"file": ("riff.mid", midi.content)})
    assert ok.status_code == 200, ok.text


def test_links_are_signed_and_short_lived(client, admin_headers, monkeypatch):
    assert client.get("/api/uploads/no-es-un-token").status_code == 404
    assert client.get("/api/downloads/no-es-un-token").status_code == 404
    user_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
    pid = client.post("/api/projects", json={"title": "x"}, headers=admin_headers).json()["id"]

    monkeypatch.setattr(transfer.get_settings(), "transfer_link_minutes", -1)
    expired = transfer.create_upload(user_id, "score", {})
    assert client.get(path(expired["upload_url"])).status_code == 404
    url, _ = transfer.download_url(user_id, filename="x.gp", project_id=pid, fmt="gp")
    assert client.get(path(url)).status_code == 404

    # Un enlace de descarga no vale como enlace de subida (ni al revés).
    monkeypatch.setattr(transfer.get_settings(), "transfer_link_minutes", 60)
    url, _ = transfer.download_url(user_id, filename="x.gp", project_id=pid, fmt="gp")
    assert client.get(path(url).replace("/downloads/", "/uploads/")).status_code == 404
    with pytest.raises(ValueError):
        transfer.download_url(user_id, filename="x", key="users/otro/projects/p/score.mu6")


def test_audio_needs_its_own_permission(client, admin_headers):
    plain = new_token(client, admin_headers)["token"]
    ok, text = call(client, plain, "list_audio_engines")
    assert not ok and "audio:run" in text
    ok, text = call(client, plain, "create_upload_link", kind="audio", engine="probe")
    assert not ok and "audio:run" in text

    created = new_token(client, admin_headers, audio=True)
    assert created["scopes"] == ["projects:read", "projects:write", "audio:run"]
    engines = ok_json(call(client, created["token"], "list_audio_engines"))
    assert "probe" in [e["id"] for e in engines["engines"]]


def test_audio_scope_is_only_for_experimental_roles(repos, client, admin_headers, user_headers):
    from app.access import allowed_scopes

    admin = repos.users.get_by_email("seed-admin@example.com")
    ana = repos.users.get_by_email("ana@example.com")
    assert "audio:run" in allowed_scopes(admin)
    assert allowed_scopes(ana) == ["projects:read", "projects:write"]


def test_transcribe_an_upload_into_a_project(client, admin_headers, repos):
    """El flujo completo con un engine real (`probe`) y la conversión del MIDI de un
    trabajo de transcripción (simulado) en proyecto."""
    token = new_token(client, admin_headers, audio=True)["token"]
    link = ok_json(call(client, token, "create_upload_link", kind="audio", engine="probe"))
    info = client.get(path(link["upload_url"])).json()
    assert info["purpose"] == "audio" and info["engine"] == "probe" and ".mp3" in info["accept"]

    up = client.post(path(link["upload_url"]), files={"file": ("toma.wav", wav_bytes())})
    assert up.status_code == 200, up.text
    job_id = up.json()["result"]["job_id"]
    state = ok_json(call(client, token, "get_upload", upload_id=link["upload_id"]))
    assert state["status"] == "done" and state["job"]["status"] == "queued"

    # El worker lo ejecuta.
    user_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
    run_job(repos.jobs.get_owned(job_id, user_id), repos)
    job = ok_json(call(client, token, "get_audio_job", job_id=job_id, wait_seconds=1))
    assert job["status"] == "done" and job["result"]["size_bytes"] > 0
    assert json.loads(download(client, job["outputs"][0]["download_url"]).content)["sha256"]

    # Otro engine sobre el mismo audio, sin volver a subirlo.
    again = ok_json(call(client, token, "start_audio_job", engine="probe", from_job_id=job_id))
    assert again["status"] == "queued" and again["input"] == "toma.wav"
    assert [j["job_id"] for j in ok_json(call(client, token, "list_audio_jobs"))["jobs"]] == [again["job_id"], job_id]

    ok, text = call(client, token, "audio_job_to_project", job_id=job_id)
    assert not ok and "no MIDI output" in text


@needs_node
def test_transcription_job_to_project(client, admin_headers, repos):
    token = new_token(client, admin_headers, audio=True)["token"]
    pid, _ = riff(client, token)
    midi = download(client, ok_json(call(client, token, "export_project", project_id=pid, format="midi"))["download_url"])

    user_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
    job = AudioJob(owner_id=user_id, kind="transcription", engine="basic-pitch", status="done",
                   input_filename="toma.mp3")
    key = audio_output_key(user_id, job.id, "transcription.mid")
    get_storage().put(key, midi.content)
    job.outputs = [{"name": "transcription.mid", "key": key, "kind": "midi", "meta": {}}]
    repos.jobs.create(job)

    view = ok_json(call(client, token, "get_audio_job", job_id=job.id))
    assert "audio_job_to_project" in view["next"]
    made = ok_json(call(client, token, "audio_job_to_project", job_id=job.id, title="Mi toma"))
    assert made["title"] == "Mi toma" and made["bars"] >= 2 and made["etag"]
    state = client.get(f"/api/projects/{made['project_id']}/state", headers=admin_headers).json()
    assert state["last_source"] == "import" and "basic-pitch" in state["last_label"]


@needs_node
def test_render_audio_runs_in_the_worker(client, admin_headers, repos, monkeypatch):
    from app.services import render as render_service

    token = new_token(client, admin_headers, audio=True)["token"]
    pid, _ = riff(client, token)
    seen = {}

    def fake_render(tracks, **kw):  # FluidSynth no está en el entorno de test
        seen["tracks"] = tracks
        return b"ID3-mp3-falso", []

    monkeypatch.setattr(render_service, "render_mp3", fake_render)
    ok, text = call(client, token, "render_audio", project_id=pid, instruments={"0": "no-existe"})
    assert not ok and "list_render_instruments" in text
    job = ok_json(call(client, token, "render_audio", project_id=pid, bitrate="128k"))
    assert job["kind"] == "render" and job["status"] == "queued" and job["project_id"] == pid

    user_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
    run_job(repos.jobs.get_owned(job["job_id"], user_id), repos)
    done = ok_json(call(client, token, "get_audio_job", job_id=job["job_id"]))
    assert done["status"] == "done", done
    assert seen["tracks"][0][0][:4] == b"MThd" and seen["tracks"][0][1] == {"engine": "sf2"}
    mp3 = download(client, done["outputs"][0]["download_url"])
    assert mp3.content == b"ID3-mp3-falso" and mp3.headers["content-type"] == "audio/mpeg"


def test_web_render_is_a_worker_job(client, admin_headers, repos, monkeypatch):
    """La web ya no renderiza dentro de la API: encola los MIDI del navegador."""
    from app.services import render as render_service

    seen = {}

    def fake_render(tracks, **kw):
        seen["tracks"], seen["kw"] = tracks, kw
        return b"ID3-web", ["Salamander (CC-BY)"]

    monkeypatch.setattr(render_service, "render_mp3", fake_render)
    files = [("midi", ("t0.mid", b"MThd-uno", "audio/midi")), ("midi", ("t1.mid", b"MThd-dos", "audio/midi"))]
    resp = client.post("/api/render/jobs", headers=admin_headers, files=files,
                       data={"instruments": json.dumps([{"engine": "sfz", "id": "piano"}]),
                             "bitrate": "128k", "filename": "Mi canción"})
    assert resp.status_code == 202, resp.text
    job = resp.json()
    assert job["kind"] == "render" and job["status"] == "queued" and job["source_kind"] == "midis"

    user_id = client.get("/api/auth/me", headers=admin_headers).json()["id"]
    run_job(repos.jobs.get_owned(job["id"], user_id), repos)
    done = client.get(f"/api/audio/jobs/{job['id']}", headers=admin_headers).json()
    assert done["status"] == "done", done
    # Cada MIDI con su instrumento; los que no traen, SF2 por defecto.
    assert seen["tracks"] == [(b"MThd-uno", {"engine": "sfz", "id": "piano"}), (b"MThd-dos", {"engine": "sf2"})]
    assert seen["kw"]["bitrate"] == "128k"
    name = done["outputs"][0]["name"]
    assert name == "Mi canción.mp3" or name.endswith(".mp3")
    mp3 = client.get(f"/api/audio/jobs/{job['id']}/outputs/{name}", headers=admin_headers)
    assert mp3.content == b"ID3-web"

    bad = client.post("/api/render/jobs", headers=admin_headers, files=files[:1], data={"bitrate": "1k"})
    assert bad.status_code == 400


def test_audio_job_quotas(client, admin_headers, monkeypatch):
    from app.config import get_settings

    token = new_token(client, admin_headers, audio=True)["token"]
    monkeypatch.setattr(get_settings(), "audio_jobs_active", 1)
    link = ok_json(call(client, token, "create_upload_link", kind="audio", engine="probe"))
    assert client.post(path(link["upload_url"]), files={"file": ("a.wav", wav_bytes())}).status_code == 200
    ok, text = call(client, token, "create_upload_link", kind="audio", engine="probe")
    assert not ok and "en marcha" in text
    # La API REST del Audio Lab aplica la misma cuota.
    resp = client.post("/api/audio/jobs", data={"kind": "analysis", "engine": "probe"},
                       files={"file": ("b.wav", wav_bytes())}, headers=admin_headers)
    assert resp.status_code == 429


@needs_node
def test_import_from_url(client, admin_headers, monkeypatch):
    token = new_token(client, admin_headers)["token"]
    pid, _ = riff(client, token)
    gp = download(client, ok_json(call(client, token, "export_project", project_id=pid, format="gp"))["download_url"])
    asked = {}

    def fake_fetch(url, max_bytes):
        asked["url"] = url
        return gp.content, "cancion.gp"

    monkeypatch.setattr(fetch, "fetch", fake_fetch)
    made = ok_json(call(client, token, "import_from_url", url="https://example.com/cancion.gp"))
    assert made["bars"] == 2 and made["title"] == "Riff" and asked["url"].endswith("cancion.gp")
    ok, text = call(client, token, "import_from_url", url="https://youtu.be/abc")
    assert not ok and "start_audio_job" in text


def test_fetch_refuses_internal_addresses(monkeypatch):
    for url in ("http://example.com/a.gp", "https://example.com:8443/a.gp", "https://u:p@example.com/a.gp",
                "ftp://example.com/a.gp"):
        with pytest.raises(fetch.FetchError):
            fetch.check_url(url)
    for addr in ("127.0.0.1", "10.0.0.5", "192.168.1.10", "169.254.169.254", "100.105.44.45", "::1", "fd00::1"):
        monkeypatch.setattr(fetch.socket, "getaddrinfo", lambda *a, _ip=addr, **k: [(0, 0, 0, "", (_ip, 443))])
        with pytest.raises(fetch.FetchError, match="no es pública"):
            fetch.fetch("https://trampa.example/a.gp", 1024)
    monkeypatch.setattr(fetch.socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("93.184.215.14", 443))])
    assert fetch._public_ip("example.com") == "93.184.215.14"

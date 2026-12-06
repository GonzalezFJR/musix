"""Robustez (punto 2 del plan): tokens de reseteo como hash (S12), límites en
recuperación y contacto (S13), login con Google ligado al navegador (S14), topes
de tamaño (S15) y health con aviso de disco (O8)."""

from __future__ import annotations

import io
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from app import main
from app.routers import auth as auth_router
from app.routers import projects as projects_router
from app.security import hash_token
from app.services.limits import BodyLimitMiddleware


def test_reset_links_are_stored_hashed_and_rate_limited(client, user_headers, repos, monkeypatch):
    sent = []
    monkeypatch.setattr(auth_router, "send_mail", lambda to, subject, html, **k: sent.append(html))
    body = {"email": "ana@example.com", "captcha_token": "x"}
    assert client.post("/api/auth/forgot-password", json=body).status_code == 200
    token = parse_qs(urlsplit(sent[0].split('href="')[1].split('"')[0]).query)["token"][0]
    assert repos.reset_tokens.get(token) is None  # el secreto no está en la BD…
    assert repos.reset_tokens.get(hash_token(token)) is not None  # …solo su hash

    resp = client.post("/api/auth/reset-password",
                       json={"token": token, "password": "nueva-clave-larga", "captcha_token": "x"})
    assert resp.status_code == 200, resp.text
    assert repos.reset_tokens.get(hash_token(token)) is None  # de un solo uso

    # Tres por email y hora: el cuarto, 429 (también para emails que no existen).
    assert client.post("/api/auth/forgot-password", json=body).status_code == 200
    assert client.post("/api/auth/forgot-password", json=body).status_code == 200
    assert client.post("/api/auth/forgot-password", json=body).status_code == 429


def test_contact_is_rate_limited_per_ip(client, monkeypatch):
    from app.routers import contact

    monkeypatch.setattr(contact, "client_ip", lambda request: "203.0.113.7")
    msg = {"name": "A", "email": "a@example.com", "subject": "Hola", "message": "Qué tal", "captcha_token": "x"}
    codes = [client.post("/api/contact", json=msg).status_code for _ in range(6)]
    assert codes == [201] * 5 + [429]


@pytest.fixture
def google(monkeypatch):
    monkeypatch.setattr(auth_router.settings, "google_client_id", "cid")
    monkeypatch.setattr(auth_router.settings, "google_client_secret", "secret")


def _fake_google(monkeypatch, repos):
    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    answers = iter([{"access_token": "at"}, {"sub": "g-1", "email": "seed-admin@example.com",
                                             "email_verified": True, "name": "Admin"}])
    monkeypatch.setattr(auth_router.urllib.request, "urlopen",
                        lambda *a, **k: Resp(json.dumps(next(answers)).encode()))


def test_google_login_is_bound_to_the_browser(client, google, repos, monkeypatch):
    start = client.get("/api/auth/google/login", follow_redirects=False)
    assert start.status_code in (302, 307)
    state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
    nonce = client.cookies.get(auth_router.GOOGLE_NONCE_COOKIE)
    assert nonce and "HttpOnly" in start.headers["set-cookie"] and "samesite=lax" in start.headers["set-cookie"].lower()

    # Otro navegador (sin la cookie) con ese mismo state: rechazado.
    client.cookies.clear()
    bad = client.get(f"/api/auth/google/callback?code=c&state={state}", follow_redirects=False)
    assert bad.headers["location"].endswith("/login?error=google_failed")

    # Con una cookie que no es la suya, tampoco.
    client.cookies.set(auth_router.GOOGLE_NONCE_COOKIE, "otro-nonce", path="/api/auth/google")
    bad = client.get(f"/api/auth/google/callback?code=c&state={state}", follow_redirects=False)
    assert bad.headers["location"].endswith("/login?error=google_failed")

    # Cancelar en Google.
    gone = client.get("/api/auth/google/callback?error=access_denied", follow_redirects=False)
    assert gone.headers["location"].endswith("/login?error=google_cancelled")

    # El navegador que empezó el login sí entra.
    client.cookies.set(auth_router.GOOGLE_NONCE_COOKIE, nonce, path="/api/auth/google")
    _fake_google(monkeypatch, repos)
    good = client.get(f"/api/auth/google/callback?code=c&state={state}", follow_redirects=False)
    assert "/auth/callback#access_token=" in good.headers["location"]


def test_upload_size_caps(client, admin_headers, monkeypatch):
    pid = client.post("/api/projects", json={"title": "x"}, headers=admin_headers).json()["id"]
    monkeypatch.setattr(projects_router, "MAX_SCORE_FILE_BYTES", 10)
    resp = client.post(f"/api/projects/{pid}/file", files={"file": ("a.gp5", b"x" * 11)}, headers=admin_headers)
    assert resp.status_code == 413


@pytest.mark.anyio
async def test_body_limit_middleware():
    async def app(scope, receive, send):
        while (await receive()).get("more_body"):
            pass
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    async def run(headers, chunks):
        sent = []
        queue = [{"type": "http.request", "body": c, "more_body": i < len(chunks) - 1} for i, c in enumerate(chunks)]

        async def receive():
            return queue.pop(0)

        async def send(message):
            sent.append(message)

        await BodyLimitMiddleware(app, max_bytes=10)({"type": "http", "headers": headers}, receive, send)
        return sent[0]["status"]

    assert await run([(b"content-length", b"5")], [b"12345"]) == 200
    assert await run([(b"content-length", b"999")], [b"x"]) == 413  # declarado
    assert await run([], [b"123456", b"789012"]) == 413  # a trozos, sin declarar


def test_health_reports_low_disk(client, monkeypatch):
    assert client.get("/api/health").json() == {"status": "ok"}
    monkeypatch.setattr(main, "_disk_low", lambda path: True)
    resp = client.get("/api/health")
    assert resp.status_code == 200 and resp.json()["status"] == "degraded"

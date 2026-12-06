"""Entorno de test: SQLite + disco local en un directorio temporal, sin AWS.

Las variables de entorno se fijan ANTES de importar la app (la configuración se
lee una sola vez). Cada test recibe una base de datos y un almacenamiento limpios.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path

_TMP = Path(tempfile.mkdtemp(prefix="musix-tests-"))
_REPO = Path(__file__).resolve().parents[3]

SUPERADMIN = "root@example.com"
SEED_ADMIN = "seed-admin@example.com"
SEED_PASSWORD = "seed-admin-password"

os.environ.update(
    {
        "DB_BACKEND": "sqlite",
        "SQLITE_PATH": str(_TMP / "musix.db"),
        "S3_BUCKET_NAME": "",
        "FILES_DIR": str(_TMP / "files"),
        "SOUNDBANKS_DIR": str(_TMP / "soundbanks"),
        "SECRET_KEY": "test-secret-key-with-more-than-32-bytes!!",
        "ADMIN_USERNAME": SEED_ADMIN,
        "ADMIN_PASSWORD": SEED_PASSWORD,
        "SUPERADMIN_EMAILS": SUPERADMIN,
        "ALLOW_REGISTRATION": "false",
        "AUTH_DISABLED": "false",
        "EXPERIMENTAL_ROLES": "admin",
        "PUBLIC_BASE_URL": "https://musix.test",
        "SMTP_HOST": "",
        "GOOGLE_CLIENT_ID": "",
        "GOOGLE_CLIENT_SECRET": "",
        "CLIENT_IP_HEADER": "",
        "LOGIN_MAX_FAILURES": "5",
        "SCORE_ENGINE_DIR": str(_REPO / "apps" / "score-engine"),
    }
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import database, db, storage  # noqa: E402
from app.main import app  # noqa: E402
from app.routers import auth as auth_router  # noqa: E402
from app.routers import contact as contact_router  # noqa: E402


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    """BD y ficheros nuevos por test; captcha siempre válido (sin red)."""
    db.get_repositories.cache_clear()
    storage.get_storage.cache_clear()
    for name in ("musix.db", "musix.db-wal", "musix.db-shm"):
        (_TMP / name).unlink(missing_ok=True)
    shutil.rmtree(_TMP / "files", ignore_errors=True)
    database.init_db()  # siembra el admin de ADMIN_USERNAME
    auth_router.login_limiter._hits.clear()
    auth_router.forgot_limiter_email.reset()
    auth_router.forgot_limiter_ip.reset()
    contact_router.contact_limiter.reset()
    from app.services.ratelimit import score_engine_limiter

    score_engine_limiter.reset()
    monkeypatch.setattr(auth_router, "verify_turnstile", lambda *a, **k: True)
    monkeypatch.setattr(contact_router, "verify_turnstile", lambda *a, **k: True)
    yield


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture
def repos():
    return db.get_repositories()


def login(client: TestClient, email: str, password: str) -> dict:
    resp = client.post("/api/auth/login", data={"username": email, "password": password})
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.fixture
def admin_headers(client) -> dict:
    """Sesión del admin sembrado (es superadmin: ADMIN_USERNAME cuenta como tal)."""
    return login(client, SEED_ADMIN, SEED_PASSWORD)


def invite(client: TestClient, admin_headers: dict, email: str, role: str = "standard") -> dict:
    resp = client.post(
        "/api/admin/invitations", json={"email": email, "role": role}, headers=admin_headers
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def accept(client: TestClient, invitation: dict, password: str = "una-clave-larga") -> dict:
    from urllib.parse import parse_qs, urlsplit

    query = parse_qs(urlsplit(invitation["invite_url"]).query)
    resp = client.post(
        "/api/auth/invitation/accept",
        json={"email": query["email"][0], "token": query["token"][0], "password": password},
    )
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.fixture
def user_headers(client, admin_headers) -> dict:
    """Sesión de un usuario normal (rol `standard`), creado por invitación."""
    return accept(client, invite(client, admin_headers, "ana@example.com"))

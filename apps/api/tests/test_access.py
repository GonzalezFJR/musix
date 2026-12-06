"""Registro cerrado, invitaciones, superadmin y funciones experimentales."""

from urllib.parse import parse_qs, urlsplit

import pytest

from app.models import User, normalize_role
from app.routers.auth import GoogleLoginRefused, resolve_google_user
from app.security import create_access_token, sign_state, verify_password

from .conftest import SEED_ADMIN, SUPERADMIN, accept, invite, login


# ── Registro cerrado ─────────────────────────────────────────────
def test_public_registration_is_closed(client):
    resp = client.post(
        "/api/auth/register",
        json={"email": "nuevo@example.com", "password": "una-clave-larga", "captcha_token": "x"},
    )
    assert resp.status_code == 403
    assert client.get("/api/public-config").json()["registration_enabled"] is False


def test_anonymous_requests_are_rejected(client):
    for path in ("/api/projects", "/api/folders", "/api/auth/me", "/api/admin/users"):
        assert client.get(path).status_code == 401, path


# ── Invitaciones ─────────────────────────────────────────────────
def test_invitation_flow_creates_standard_user(client, admin_headers):
    invitation = invite(client, admin_headers, "ana@example.com")
    assert invitation["role"] == "standard"
    assert invitation["email_sent"] is False  # sin SMTP en tests: se devuelve el enlace

    query = parse_qs(urlsplit(invitation["invite_url"]).query)
    info = client.get(
        "/api/auth/invitation", params={"email": "ana@example.com", "token": query["token"][0]}
    )
    assert info.status_code == 200 and info.json()["email"] == "ana@example.com"

    headers = accept(client, invitation)
    me = client.get("/api/auth/me", headers=headers).json()
    assert (me["role"], me["experimental"], me["is_superadmin"]) == ("standard", False, False)

    # La invitación es de un solo uso.
    assert client.get("/api/admin/invitations", headers=admin_headers).json() == []
    again = client.post(
        "/api/auth/invitation/accept",
        json={"email": "ana@example.com", "token": query["token"][0], "password": "otra-clave-larga"},
    )
    assert again.status_code == 404


def test_invitation_rejects_wrong_token_and_short_password(client, admin_headers):
    invitation = invite(client, admin_headers, "ana@example.com")
    token = parse_qs(urlsplit(invitation["invite_url"]).query)["token"][0]
    bad = client.post(
        "/api/auth/invitation/accept",
        json={"email": "ana@example.com", "token": "no-es-el-token", "password": "una-clave-larga"},
    )
    assert bad.status_code == 404
    short = client.post(
        "/api/auth/invitation/accept",
        json={"email": "ana@example.com", "token": token, "password": "corta"},
    )
    assert short.status_code == 422


def test_only_admins_can_invite(client, user_headers):
    resp = client.post(
        "/api/admin/invitations", json={"email": "otro@example.com"}, headers=user_headers
    )
    assert resp.status_code == 403


# ── Superadmin ───────────────────────────────────────────────────
def test_only_superadmin_manages_admins(client, admin_headers, repos):
    # Un admin "normal" (nombrado por el superadmin)…
    admin2 = accept(client, invite(client, admin_headers, "admin2@example.com", role="admin"))
    assert client.get("/api/auth/me", headers=admin2).json()["is_superadmin"] is False
    user = repos.users.get_by_email("admin2@example.com")
    seed = repos.users.get_by_email(SEED_ADMIN)

    # …puede invitar usuarios normales, pero no crear ni tocar admins.
    assert invite(client, admin2, "ana@example.com")["role"] == "standard"
    resp = client.post(
        "/api/admin/invitations", json={"email": "x@example.com", "role": "admin"}, headers=admin2
    )
    assert resp.status_code == 403
    ana = accept(client, invite(client, admin2, "ana@example.com"))
    ana_id = client.get("/api/auth/me", headers=ana).json()["id"]
    promote = client.patch(f"/api/admin/users/{ana_id}", json={"role": "admin"}, headers=admin2)
    assert promote.status_code == 403

    # Nadie puede degradar ni borrar al superadmin.
    for headers in (admin2, admin_headers):
        demote = client.patch(f"/api/admin/users/{seed.id}", json={"role": "standard"}, headers=headers)
        assert demote.status_code == 403
    assert client.delete(f"/api/admin/users/{seed.id}", headers=admin2).status_code == 403

    # El superadmin sí puede nombrar y degradar admins.
    assert client.patch(f"/api/admin/users/{ana_id}", json={"role": "admin"}, headers=admin_headers).status_code == 200
    assert client.patch(f"/api/admin/users/{user.id}", json={"role": "standard"}, headers=admin_headers).status_code == 200
    stats = client.post("/api/admin/recompute-stats", headers=admin_headers).json()
    assert (stats["users_admin"], stats["users_standard"]) == (2, 1)


# ── Google ───────────────────────────────────────────────────────
def _google(email: str, sub: str = "g-1", verified=True) -> dict:
    return {"sub": sub, "email": email, "email_verified": verified, "name": "Nombre"}


def test_google_login_requires_invitation(client, admin_headers, repos):
    with pytest.raises(GoogleLoginRefused) as exc:
        resolve_google_user(_google("desconocido@example.com"), repos)
    assert exc.value.code == "not_invited"
    assert repos.users.get_by_email("desconocido@example.com") is None

    invite(client, admin_headers, "ana@example.com")
    user = resolve_google_user(_google("ana@example.com"), repos)
    assert user.role == "standard" and user.google_sub == "g-1"
    assert repos.invitations.get("ana@example.com") is None


def test_google_login_rejects_unverified_email(repos):
    with pytest.raises(GoogleLoginRefused) as exc:
        resolve_google_user(_google(SUPERADMIN, verified=False), repos)
    assert exc.value.code == "email_not_verified"


def test_superadmin_enters_with_google_without_invitation(client, repos):
    user = resolve_google_user(_google(SUPERADMIN), repos)
    assert user.role == "admin"
    headers = {"Authorization": f"Bearer {create_access_token(user.id)}"}
    me = client.get("/api/auth/me", headers=headers).json()
    assert me["is_superadmin"] is True and me["experimental"] is True


def test_promoting_a_preexisting_account_to_superadmin_drops_its_password(repos):
    # Cuenta creada cuando el registro era abierto y no verificaba el email.
    from app.security import hash_password

    repos.users.create(User(email=SUPERADMIN, hashed_password=hash_password("clave-de-otro")))
    user = resolve_google_user(_google(SUPERADMIN), repos)
    assert user.role == "admin"
    assert repos.users.get_by_email(SUPERADMIN).hashed_password == ""


def test_password_login_on_google_only_account_is_401_not_500(client, repos):
    resolve_google_user(_google(SUPERADMIN), repos)
    resp = client.post("/api/auth/login", data={"username": SUPERADMIN, "password": "loquesea"})
    assert resp.status_code == 401
    assert verify_password("x", "no-es-un-hash") is False


# ── Sesión ───────────────────────────────────────────────────────
def test_login_is_rate_limited(client):
    for _ in range(5):
        resp = client.post("/api/auth/login", data={"username": "ana@example.com", "password": "mal"})
        assert resp.status_code == 401
    resp = client.post("/api/auth/login", data={"username": "ana@example.com", "password": "mal"})
    assert resp.status_code == 429


def test_oauth_state_token_is_not_a_session(client):
    headers = {"Authorization": f"Bearer {sign_state({'sub': 'cualquiera'})}"}
    assert client.get("/api/auth/me", headers=headers).status_code == 401


def test_legacy_roles_map_to_standard():
    assert normalize_role("free") == normalize_role("invited") == "standard"
    assert normalize_role("pro") == "pro" and normalize_role("admin") == "admin"
    assert User(email="a@b.c", role="free").role == "standard"


# ── Funciones experimentales (backend) ───────────────────────────
# Lo pesado (audio en el servidor): solo admins. Lo ligero (partituras): todos.
EXPERIMENTAL_GETS = (
    "/api/audio/engines",
    "/api/audio/jobs",
    "/api/instruments",
)
LIGHT_GETS = ("/api/score/ops", "/api/score/health")


def test_server_audio_is_admin_only(client, user_headers, admin_headers):
    for path in EXPERIMENTAL_GETS:
        assert client.get(path).status_code == 401, path
        assert client.get(path, headers=user_headers).status_code == 403, path
        assert client.get(path, headers=admin_headers).status_code == 200, path
    posts = {
        "/api/render/jobs": {"data": {"instruments": "[]"}},
        "/api/audio/jobs": {"data": {"kind": "analysis", "engine": "probe"}},
    }
    for path, kwargs in posts.items():
        assert client.post(path, headers=user_headers, **kwargs).status_code == 403, path


def test_light_score_features_are_for_every_account(client, user_headers):
    """Score API y MIDI→proyecto solo manipulan partituras: abiertos a `standard`."""
    for path in LIGHT_GETS:
        assert client.get(path).status_code == 401, path
        assert client.get(path, headers=user_headers).status_code == 200, path
    project = client.post("/api/projects", json={"title": "T"}, headers=user_headers).json()
    resp = client.post(f"/api/score/{project['id']}/new", json={}, headers=user_headers)
    assert resp.status_code == 201, resp.text
    resp = client.post(f"/api/score/{project['id']}/ops", json={"ops": [], "expected_etag": resp.json()["etag"]},
                       headers=user_headers)
    assert resp.status_code == 200, resp.text
    # Un MIDI roto da 400 (no 403): la conversión está permitida.
    bad = client.post("/api/projects/from-midi", files={"file": ("a.mid", b"MThd", "audio/midi")}, headers=user_headers)
    assert bad.status_code == 400


def test_score_engine_calls_are_rate_limited(client, user_headers, monkeypatch):
    from app.services import ratelimit

    monkeypatch.setattr(ratelimit, "score_engine_limiter", ratelimit.RateLimiter(2, 60))
    project = client.post("/api/projects", json={"title": "T"}, headers=user_headers).json()
    codes = [client.get(f"/api/score/{project['id']}", headers=user_headers).status_code for _ in range(3)]
    assert codes[2] == 429, codes


def test_audio_jobs_only_accept_youtube_links(client, admin_headers):
    for url in ("http://169.254.169.254/latest/meta-data/", "https://example.com/a.mp3"):
        resp = client.post(
            "/api/audio/jobs",
            data={"kind": "analysis", "engine": "probe", "youtube_url": url},
            headers=admin_headers,
        )
        assert resp.status_code == 400, url

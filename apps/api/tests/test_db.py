"""Capa de datos: migración de SQLite y adaptador DynamoDB (el de producción)."""

import sqlite3
from datetime import timedelta

import pytest

from app.db.sqlite import SqliteRepositories
from app.models import (
    ApiToken,
    AuditEvent,
    Folder,
    Invitation,
    McpCall,
    OAuthClient,
    OAuthCode,
    OAuthGrant,
    OAuthRefreshToken,
    Project,
    ScoreVersion,
    User,
    utcnow,
)


def test_sqlite_migrates_legacy_roles(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE users (
            id TEXT PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL UNIQUE,
            hashed_password TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'free', author_name TEXT NOT NULL DEFAULT '',
            first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
            location TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT 'normal',
            preferences TEXT NOT NULL DEFAULT '{}', google_sub TEXT UNIQUE,
            project_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
        CREATE TABLE stats (
            pk TEXT PRIMARY KEY, user_count INTEGER NOT NULL DEFAULT 0,
            project_count INTEGER NOT NULL DEFAULT 0, users_admin INTEGER NOT NULL DEFAULT 0,
            users_free INTEGER NOT NULL DEFAULT 0, users_pro INTEGER NOT NULL DEFAULT 0,
            users_invited INTEGER NOT NULL DEFAULT 0);
        INSERT INTO stats VALUES ('GLOBAL', 3, 0, 1, 1, 0, 1);
        INSERT INTO users (id, email, email_key, role, created_at)
            VALUES ('1', 'a@x.es', 'a@x.es', 'free', '2026-01-01T00:00:00+00:00'),
                   ('2', 'b@x.es', 'b@x.es', 'invited', '2026-01-01T00:00:00+00:00'),
                   ('3', 'c@x.es', 'c@x.es', 'admin', '2026-01-01T00:00:00+00:00');
        """
    )
    conn.commit()
    conn.close()

    repos = SqliteRepositories(path)
    assert repos.users.get_by_email("a@x.es").role == "standard"
    assert repos.users.get_by_email("b@x.es").role == "standard"
    stats = repos.stats.get()
    assert (stats.users_admin, stats.users_standard, stats.users_pro) == (1, 2, 0)
    assert repos.stats.recompute().users_standard == 2


# ── DynamoDB (simulado con moto) ─────────────────────────────────
@pytest.fixture
def dynamo(monkeypatch):
    moto = pytest.importorskip("moto")
    import boto3

    from app.config import get_settings
    from app.db import dynamo as dynamo_module

    settings = get_settings()
    with moto.mock_aws():
        monkeypatch.setattr(settings, "dynamodb_endpoint_url", None)
        boto3.client("dynamodb", region_name=settings.aws_region).create_table(
            TableName=settings.dynamodb_table,
            BillingMode="PAY_PER_REQUEST",
            AttributeDefinitions=[
                {"AttributeName": n, "AttributeType": "S"}
                for n in ("pk", "sk", "gsi1pk", "gsi1sk", "gsi3pk", "gsi3sk")
            ],
            KeySchema=[
                {"AttributeName": "pk", "KeyType": "HASH"},
                {"AttributeName": "sk", "KeyType": "RANGE"},
            ],
            GlobalSecondaryIndexes=[
                {
                    "IndexName": name,
                    "KeySchema": [
                        {"AttributeName": f"{name.lower()}pk", "KeyType": "HASH"},
                        {"AttributeName": f"{name.lower()}sk", "KeyType": "RANGE"},
                    ],
                    "Projection": {"ProjectionType": "ALL"},
                }
                for name in ("GSI1", "GSI3")
            ],
        )
        dynamo_module._table.cache_clear()
        yield dynamo_module.DynamoRepositories()
        dynamo_module._table.cache_clear()


def test_dynamo_invitations(dynamo):
    now = utcnow()
    for i, email in enumerate(("Ana@Example.com", "luis@example.com")):
        dynamo.invitations.put(
            Invitation(
                email=email,
                token_hash=f"hash-{i}",
                role="standard",
                invited_by="admin-id",
                created_at=now + timedelta(seconds=i),
                expires_at=now + timedelta(days=14),
            )
        )
    # Búsqueda sin distinguir mayúsculas; listado del más reciente al más antiguo.
    assert dynamo.invitations.get("ana@example.com").token_hash == "hash-0"
    assert [i.email for i in dynamo.invitations.list_all()] == ["luis@example.com", "Ana@Example.com"]
    # Reinvitar reemplaza la pendiente (una por email).
    dynamo.invitations.put(
        Invitation(email="ana@example.com", token_hash="nuevo", expires_at=now + timedelta(days=1))
    )
    assert dynamo.invitations.get("ANA@example.com").token_hash == "nuevo"
    assert len(dynamo.invitations.list_all()) == 2
    dynamo.invitations.delete("ana@example.com")
    assert dynamo.invitations.get("ana@example.com") is None
    # Las invitaciones no se mezclan con el listado de usuarios (comparten GSI1).
    assert dynamo.users.list_all()[0] == []


def test_dynamo_api_tokens_and_mcp_log(dynamo):
    now = utcnow()
    user = dynamo.users.create(User(email="pat@example.com", role="admin"))
    old = ApiToken(user_id=user.id, name="viejo", token_hash="h1", prefix="mu6_pat_aaaa",
                   created_at=now - timedelta(days=2))
    new = ApiToken(user_id=user.id, name="nuevo", token_hash="h2", prefix="mu6_pat_bbbb",
                   created_at=now, expires_at=now + timedelta(days=30))
    dynamo.api_tokens.create(old)
    dynamo.api_tokens.create(new)
    dynamo.api_tokens.create(ApiToken(user_id="otro", name="ajeno", token_hash="h3"))

    assert [t.name for t in dynamo.api_tokens.list_for_user(user.id)] == ["nuevo", "viejo"]
    found = dynamo.api_tokens.get_by_hash("h2")
    assert found.id == new.id and found.scopes == ["projects:read"] and found.expires_at == new.expires_at
    assert found.last_used_at is None and dynamo.api_tokens.get_by_hash("nope") is None

    found.last_used_at = now
    dynamo.api_tokens.touch(found)
    assert dynamo.api_tokens.get_by_hash("h2").last_used_at == now

    # Revocar es inmediato, y `touch` no resucita un token ya borrado.
    dynamo.api_tokens.delete(old)
    assert dynamo.api_tokens.get_by_hash("h1") is None
    old.last_used_at = now
    dynamo.api_tokens.touch(old)
    assert dynamo.api_tokens.get_by_hash("h1") is None

    # Borrar al usuario se lleva sus tokens (viven fuera de su partición).
    dynamo.users.delete(user)
    assert dynamo.api_tokens.get_by_hash("h2") is None
    assert dynamo.api_tokens.get_by_hash("h3") is not None

    for i, tool in enumerate(("list_projects", "read_bars")):
        dynamo.mcp_log.record(
            McpCall(id=f"0{i}", user_id=user.id, email=user.email, token_name="nuevo", tool=tool,
                    ok=i == 0, error="" if i == 0 else "boom", duration_ms=12, chars=345)
        )
    calls = dynamo.mcp_log.recent(10)
    assert [(c.tool, c.ok, c.error) for c in calls] == [("read_bars", False, "boom"), ("list_projects", True, "")]
    assert calls[0].duration_ms == 12 and calls[0].chars == 345 and calls[0].created_at
    assert len(dynamo.mcp_log.recent(1)) == 1


def test_dynamo_oauth_and_audit(dynamo):
    now = utcnow()
    user = dynamo.users.create(User(email="oauth@example.com", role="admin"))
    assert user.session_version == 0
    user.session_version = 3
    dynamo.users.update(user)
    assert dynamo.users.get_by_id(user.id).session_version == 3

    dynamo.oauth.put_client(OAuthClient(client_id="mu6c_x", client_name="X", redirect_uris=["https://x/cb"]))
    assert dynamo.oauth.get_client("mu6c_x").redirect_uris == ["https://x/cb"]
    assert dynamo.oauth.get_client("nope") is None

    code = OAuthCode(code_hash="c1", user_id=user.id, client_id="mu6c_x", redirect_uri="https://x/cb",
                     code_challenge="ch", scopes=["projects:read"], resource="https://m/mcp",
                     expires_at=now + timedelta(minutes=5))
    dynamo.oauth.put_code(code)
    assert dynamo.oauth.take_code("c1") == code
    assert dynamo.oauth.take_code("c1") is None  # de un solo uso

    grant = OAuthGrant(user_id=user.id, client_id="mu6c_x", client_name="X", scopes=["projects:read"])
    dynamo.oauth.put_grant(grant)
    assert dynamo.oauth.get_grant(user.id, grant.id) == grant
    assert [g.id for g in dynamo.oauth.list_grants(user.id)] == [grant.id]
    grant.last_used_at = now
    dynamo.oauth.touch_grant(grant)
    assert dynamo.oauth.get_grant(user.id, grant.id).last_used_at == now

    rt = OAuthRefreshToken(token_hash="r1", grant_id=grant.id, user_id=user.id, client_id="mu6c_x",
                           expires_at=now + timedelta(days=30))
    dynamo.oauth.put_refresh(rt)
    assert dynamo.oauth.get_refresh("r1").used_at is None
    assert dynamo.oauth.mark_refresh_used("r1", now) is True
    assert dynamo.oauth.mark_refresh_used("r1", now) is False  # atómico
    assert dynamo.oauth.get_refresh("r1").used_at == now
    assert dynamo.oauth.mark_refresh_used("nope", now) is False

    # Revocar, o borrar al usuario, se lleva la concesión; `touch` no la resucita.
    dynamo.oauth.delete_grant(grant)
    dynamo.oauth.touch_grant(grant)
    assert dynamo.oauth.get_grant(user.id, grant.id) is None
    dynamo.oauth.put_grant(grant)
    dynamo.users.delete(user)
    assert dynamo.oauth.list_grants(user.id) == []

    for i in range(3):
        dynamo.audit.record(AuditEvent(id=f"0{i}", actor_email="a@x", action=f"act{i}"))
    assert [e.action for e in dynamo.audit.recent(2)] == ["act2", "act1"]


def test_dynamo_roles_and_stats(dynamo):
    dynamo.users.create(User(email="a@x.es", role="admin"))
    user = dynamo.users.create(User(email="b@x.es"))
    assert dynamo.users.get_by_email("B@x.es").role == "standard"
    # Un usuario guardado con un rol antiguo se lee como `standard`…
    dynamo._t = dynamo.users._t
    dynamo._t.update_item(
        Key={"pk": f"USER#{user.id}", "sk": "PROFILE"},
        UpdateExpression="SET #r = :r",
        ExpressionAttributeNames={"#r": "role"},
        ExpressionAttributeValues={":r": "free"},
    )
    assert dynamo.users.get_by_id(user.id).role == "standard"
    # …y los contadores antiguos cuentan como `standard`.
    dynamo._t.update_item(
        Key={"pk": "STATS", "sk": "GLOBAL"},
        UpdateExpression="ADD users_free :n",
        ExpressionAttributeValues={":n": 2},
    )
    assert dynamo.stats.get().users_standard == 3
    recomputed = dynamo.stats.recompute()
    assert (recomputed.users_admin, recomputed.users_standard) == (1, 1)
    assert dynamo.stats.get().users_standard == 1


def test_dynamo_listings_follow_pagination(dynamo, monkeypatch):
    owner = "owner-1"
    for i in range(7):
        dynamo.projects.create(Project(owner_id=owner, title=f"P{i}"))
        dynamo.folders.create(Folder(owner_id=owner, name=f"F{i}"))
    # Fuerza páginas de 2 elementos, como si cada respuesta topase el límite de 1 MB.
    table = dynamo.projects._t
    real_query = table.query
    monkeypatch.setattr(table, "query", lambda **kw: real_query(**{**kw, "Limit": 2}))
    assert len(dynamo.projects.list_for_owner(owner)) == 7
    assert len(dynamo.folders.list_for_owner(owner)) == 7


def _trash_and_versions(repos, owner: str) -> None:
    keep = repos.projects.create(Project(owner_id=owner, title="Vivo"))
    gone = repos.projects.create(Project(owner_id=owner, title="Borrado"))
    gone.deleted_at = utcnow()
    repos.projects.update(gone)
    assert [p.id for p in repos.projects.list_for_owner(owner)] == [keep.id]
    assert [p.id for p in repos.projects.list_trashed(owner)] == [gone.id]
    assert repos.projects.get_owned(gone.id, owner) is None
    assert repos.projects.get_owned(gone.id, owner, include_deleted=True).deleted_at is not None

    now = utcnow()
    older = ScoreVersion(project_id=keep.id, owner_id=owner, etag="a", source="editor",
                         created_at=now - timedelta(minutes=5))
    newer = ScoreVersion(project_id=keep.id, owner_id=owner, etag="b", source="mcp", label="x", created_at=now)
    repos.versions.put(newer)
    repos.versions.put(older)
    assert [v.etag for v in repos.versions.list_for_project(keep.id)] == ["b", "a"]
    assert repos.versions.get(keep.id, older.id).source == "editor"
    # Reemplazar con otra fecha (fusión de guardados del editor) no deja duplicados.
    repos.versions.delete(older)
    older.created_at = now + timedelta(minutes=1)
    repos.versions.put(older)
    assert [v.etag for v in repos.versions.list_for_project(keep.id)] == ["a", "b"]
    repos.versions.delete_for_project(keep.id)
    assert repos.versions.list_for_project(keep.id) == []


def test_sqlite_trash_and_versions(tmp_path):
    _trash_and_versions(SqliteRepositories(tmp_path / "t.db"), "owner-1")


def test_dynamo_trash_and_versions(dynamo):
    _trash_and_versions(dynamo, "owner-1")


def test_sqlite_adds_trash_column_to_old_databases(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE projects (
            id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, folder_id TEXT,
            title TEXT NOT NULL DEFAULT '', artist TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '', has_score INTEGER NOT NULL DEFAULT 0,
            original_filename TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO projects (id, owner_id, title, created_at, updated_at)
            VALUES ('p1', 'o1', 'Antiguo', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');
        """
    )
    conn.commit()
    conn.close()
    repos = SqliteRepositories(path)
    assert [p.title for p in repos.projects.list_for_owner("o1")] == ["Antiguo"]


def test_dynamo_login_events_keep_the_ip(dynamo):
    from app.models import LoginEvent

    dynamo.events.record_login(LoginEvent(user_id="u1", email="a@example.com", ip="203.0.113.9"))
    dynamo.events.record_login(LoginEvent(user_id="u1", email="a@example.com"))
    assert [e.ip for e in dynamo.events.recent_logins()] == [None, "203.0.113.9"]

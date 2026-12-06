"""Backend de datos: SQLite (desarrollo local).

Implementación alternativa a DynamoDB para correr en local sin AWS. Cumple el
mismo `Repositories` Protocol (app/db/base.py) y replica la semántica observable
del backend DynamoDB (app/db/dynamo.py): unicidad de email, índice por google_sub,
contadores `project_count`/estadísticas, orden de listados y cursores opacos.

Toda la persistencia vive en un único fichero (`settings.sqlite_path`). El acceso
se serializa con un lock porque FastAPI ejecuta los endpoints síncronos en un pool
de hilos y `sqlite3` no comparte conexiones entre hilos con seguridad.
"""

from __future__ import annotations

import base64
import json
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Optional

from ..models import (
    ApiToken,
    AuditEvent,
    AudioJob,
    ContactMessage,
    Folder,
    GlobalStats,
    Invitation,
    LoginEvent,
    McpCall,
    OAuthClient,
    OAuthCode,
    OAuthGrant,
    OAuthRefreshToken,
    PasswordResetToken,
    Project,
    ScoreVersion,
    User,
    normalize_role,
    utcnow,
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL,
    email_key     TEXT NOT NULL UNIQUE,
    hashed_password TEXT NOT NULL DEFAULT '',
    display_name  TEXT NOT NULL DEFAULT '',
    role          TEXT NOT NULL DEFAULT 'standard',
    author_name   TEXT NOT NULL DEFAULT '',
    first_name    TEXT NOT NULL DEFAULT '',
    last_name     TEXT NOT NULL DEFAULT '',
    location      TEXT NOT NULL DEFAULT '',
    theme         TEXT NOT NULL DEFAULT 'normal',
    preferences   TEXT NOT NULL DEFAULT '{}',
    google_sub    TEXT UNIQUE,
    project_count INTEGER NOT NULL DEFAULT 0,
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
    id         TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL,
    name       TEXT NOT NULL DEFAULT '',
    parent_id  TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_folders_owner ON folders(owner_id);
CREATE TABLE IF NOT EXISTS projects (
    id                TEXT PRIMARY KEY,
    owner_id          TEXT NOT NULL,
    folder_id         TEXT,
    title             TEXT NOT NULL DEFAULT '',
    artist            TEXT NOT NULL DEFAULT '',
    description       TEXT NOT NULL DEFAULT '',
    has_score         INTEGER NOT NULL DEFAULT 0,
    original_filename TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    deleted_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);
CREATE TABLE IF NOT EXISTS score_versions (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    data        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_score_versions ON score_versions(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_projects_folder ON projects(owner_id, folder_id);
CREATE TABLE IF NOT EXISTS login_events (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    email      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_user ON login_events(user_id);
CREATE TABLE IF NOT EXISTS reset_tokens (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    email      TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invitations (
    email_key  TEXT PRIMARY KEY,
    email      TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    role       TEXT NOT NULL DEFAULT 'standard',
    invited_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_tokens (
    token_hash   TEXT PRIMARY KEY,
    id           TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    name         TEXT NOT NULL DEFAULT '',
    prefix       TEXT NOT NULL DEFAULT '',
    scopes       TEXT NOT NULL DEFAULT '[]',
    created_at   TEXT NOT NULL,
    expires_at   TEXT,
    last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens (user_id, created_at);
CREATE TABLE IF NOT EXISTS mcp_calls (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    email       TEXT NOT NULL DEFAULT '',
    token_id    TEXT NOT NULL DEFAULT '',
    token_name  TEXT NOT NULL DEFAULT '',
    tool        TEXT NOT NULL,
    ok          INTEGER NOT NULL DEFAULT 1,
    error       TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    chars       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id  TEXT PRIMARY KEY,
    data       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash  TEXT PRIMARY KEY,
    data       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_grants (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    created_at TEXT NOT NULL,
    data       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_grants_user ON oauth_grants (user_id);
CREATE TABLE IF NOT EXISTS oauth_refresh (
    token_hash TEXT PRIMARY KEY,
    grant_id   TEXT NOT NULL,
    used_at    TEXT,
    data       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_events (
    id         TEXT PRIMARY KEY,
    data       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS contacts (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    email      TEXT NOT NULL,
    subject    TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audio_jobs (
    id            TEXT PRIMARY KEY,
    owner_id      TEXT NOT NULL,
    kind          TEXT NOT NULL,
    engine        TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'queued',
    source_kind   TEXT NOT NULL DEFAULT 'upload',
    source_ref    TEXT NOT NULL DEFAULT '',
    input_filename TEXT NOT NULL DEFAULT '',
    params        TEXT NOT NULL DEFAULT '{}',
    outputs       TEXT NOT NULL DEFAULT '[]',
    result        TEXT NOT NULL DEFAULT '{}',
    error         TEXT NOT NULL DEFAULT '',
    logs          TEXT NOT NULL DEFAULT '',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_owner ON audio_jobs(owner_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON audio_jobs(status, created_at);
CREATE TABLE IF NOT EXISTS stats (
    pk            TEXT PRIMARY KEY,
    user_count    INTEGER NOT NULL DEFAULT 0,
    project_count INTEGER NOT NULL DEFAULT 0,
    users_admin   INTEGER NOT NULL DEFAULT 0,
    users_standard INTEGER NOT NULL DEFAULT 0,
    users_pro     INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO stats(pk) VALUES ('GLOBAL');
"""


# ── Helpers ──────────────────────────────────────────────────────
def _iso(dt) -> Optional[str]:
    return dt.isoformat() if isinstance(dt, datetime) else dt


def _dt(value):
    return datetime.fromisoformat(value) if isinstance(value, str) else value


def _email_key(email: str) -> str:
    return email.strip().lower()


def _encode_cursor(offset: int) -> str:
    return base64.urlsafe_b64encode(json.dumps({"o": offset}).encode()).decode()


def _decode_cursor(cursor: Optional[str]) -> int:
    if not cursor:
        return 0
    try:
        return int(json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())["o"])
    except Exception:  # noqa: BLE001 — cursor inválido → desde el principio
        return 0


# ── Repositorios ─────────────────────────────────────────────────
class _UserRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> User:
        prefs = r["preferences"]
        return User(
            id=r["id"],
            email=r["email"],
            hashed_password=r["hashed_password"] or "",
            display_name=r["display_name"] or "",
            role=r["role"] or "standard",
            author_name=r["author_name"] or "",
            first_name=r["first_name"] or "",
            last_name=r["last_name"] or "",
            location=r["location"] or "",
            theme=r["theme"] or "normal",
            preferences=json.loads(prefs) if prefs else {},
            google_sub=r["google_sub"],
            project_count=int(r["project_count"] or 0),
            session_version=int(r["session_version"] or 0),
            created_at=_dt(r["created_at"]),
        )

    @staticmethod
    def _params(u: User) -> dict:
        return {
            "id": u.id,
            "email": u.email,
            "email_key": _email_key(u.email),
            "hashed_password": u.hashed_password,
            "display_name": u.display_name,
            "role": u.role,
            "author_name": u.author_name,
            "first_name": u.first_name,
            "last_name": u.last_name,
            "location": u.location,
            "theme": u.theme,
            "preferences": json.dumps(u.preferences or {}),
            "google_sub": u.google_sub,
            "project_count": int(u.project_count or 0),
            "session_version": int(u.session_version or 0),
            "created_at": _iso(u.created_at),
        }

    def get_by_id(self, user_id: str) -> Optional[User]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM users WHERE id = ?", (user_id,)
            ).fetchone()
        return self._from_row(row) if row else None

    def get_by_email(self, email: str) -> Optional[User]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM users WHERE email_key = ?", (_email_key(email),)
            ).fetchone()
        return self._from_row(row) if row else None

    def get_by_google_sub(self, sub: str) -> Optional[User]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM users WHERE google_sub = ?", (sub,)
            ).fetchone()
        return self._from_row(row) if row else None

    def create(self, user: User) -> User:
        params = self._params(user)
        with self._db.lock, self._db.conn:
            try:
                self._db.conn.execute(
                    """INSERT INTO users (id, email, email_key, hashed_password,
                        display_name, role, author_name, first_name, last_name,
                        location, theme, preferences, google_sub, project_count,
                        session_version, created_at)
                       VALUES (:id, :email, :email_key, :hashed_password, :display_name,
                        :role, :author_name, :first_name, :last_name, :location, :theme,
                        :preferences, :google_sub, :project_count, :session_version,
                        :created_at)""",
                    params,
                )
            except sqlite3.IntegrityError as exc:
                # Unicidad de email (replica ValueError("email_exists") de DynamoDB).
                raise ValueError("email_exists") from exc
            self._db.bump(user_delta=1, role_deltas={user.role: 1})
        return user

    def update(self, user: User, *, previous_email: Optional[str] = None) -> User:
        params = self._params(user)
        with self._db.lock, self._db.conn:
            try:
                self._db.conn.execute(
                    """UPDATE users SET email=:email, email_key=:email_key,
                        hashed_password=:hashed_password, display_name=:display_name,
                        role=:role, author_name=:author_name, first_name=:first_name,
                        last_name=:last_name, location=:location, theme=:theme,
                        preferences=:preferences, google_sub=:google_sub,
                        project_count=:project_count, session_version=:session_version,
                        created_at=:created_at
                       WHERE id=:id""",
                    params,
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError("email_exists") from exc
        return user

    def delete(self, user: User) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "DELETE FROM score_versions WHERE project_id IN (SELECT id FROM projects WHERE owner_id = ?)",
                (user.id,),
            )
            self._db.conn.execute("DELETE FROM projects WHERE owner_id = ?", (user.id,))
            self._db.conn.execute("DELETE FROM folders WHERE owner_id = ?", (user.id,))
            self._db.conn.execute("DELETE FROM login_events WHERE user_id = ?", (user.id,))
            self._db.conn.execute("DELETE FROM api_tokens WHERE user_id = ?", (user.id,))
            self._db.conn.execute("DELETE FROM oauth_grants WHERE user_id = ?", (user.id,))
            self._db.conn.execute("DELETE FROM users WHERE id = ?", (user.id,))
            self._db.bump(
                user_delta=-1,
                project_delta=-int(user.project_count or 0),
                role_deltas={user.role: -1},
            )

    def list_all(
        self, limit: int = 50, cursor: Optional[str] = None
    ) -> tuple[list[User], Optional[str]]:
        offset = _decode_cursor(cursor)
        with self._db.lock:
            # Mismo orden que la GSI1 de DynamoDB: role, created_at, id.
            rows = self._db.conn.execute(
                "SELECT * FROM users ORDER BY role, created_at, id LIMIT ? OFFSET ?",
                (limit + 1, offset),
            ).fetchall()
        users = [self._from_row(r) for r in rows[:limit]]
        next_cursor = _encode_cursor(offset + limit) if len(rows) > limit else None
        return users, next_cursor


class _FolderRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> Folder:
        return Folder(
            id=r["id"],
            owner_id=r["owner_id"],
            name=r["name"] or "",
            parent_id=r["parent_id"],
            created_at=_dt(r["created_at"]),
        )

    def list_for_owner(self, owner_id: str) -> list[Folder]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM folders WHERE owner_id = ?", (owner_id,)
            ).fetchall()
        folders = [self._from_row(r) for r in rows]
        folders.sort(key=lambda f: f.name.lower())
        return folders

    def get_owned(self, folder_id: str, owner_id: str) -> Optional[Folder]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM folders WHERE id = ? AND owner_id = ?",
                (folder_id, owner_id),
            ).fetchone()
        return self._from_row(row) if row else None

    def create(self, folder: Folder) -> Folder:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT INTO folders (id, owner_id, name, parent_id, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (folder.id, folder.owner_id, folder.name, folder.parent_id, _iso(folder.created_at)),
            )
        return folder

    def update(self, folder: Folder) -> Folder:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "UPDATE folders SET name = ?, parent_id = ? WHERE id = ? AND owner_id = ?",
                (folder.name, folder.parent_id, folder.id, folder.owner_id),
            )
        return folder

    def delete(self, folder: Folder) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "DELETE FROM folders WHERE id = ? AND owner_id = ?",
                (folder.id, folder.owner_id),
            )


class _ProjectRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> Project:
        return Project(
            id=r["id"],
            owner_id=r["owner_id"],
            folder_id=r["folder_id"],
            title=r["title"] or "",
            artist=r["artist"] or "",
            description=r["description"] or "",
            has_score=bool(r["has_score"]),
            original_filename=r["original_filename"],
            created_at=_dt(r["created_at"]),
            updated_at=_dt(r["updated_at"]),
            deleted_at=_dt(r["deleted_at"]) if r["deleted_at"] else None,
        )

    @staticmethod
    def _params(p: Project) -> tuple:
        return (
            p.id, p.owner_id, p.folder_id, p.title, p.artist, p.description,
            1 if p.has_score else 0, p.original_filename, _iso(p.created_at), _iso(p.updated_at),
        )

    def _list(self, owner_id: str, trashed: bool) -> list[Project]:
        cond = "deleted_at IS NOT NULL" if trashed else "deleted_at IS NULL"
        with self._db.lock:
            rows = self._db.conn.execute(
                f"SELECT * FROM projects WHERE owner_id = ? AND {cond} ORDER BY updated_at DESC",
                (owner_id,),
            ).fetchall()
        return [self._from_row(r) for r in rows]

    def list_for_owner(self, owner_id: str) -> list[Project]:
        return self._list(owner_id, trashed=False)

    def list_trashed(self, owner_id: str) -> list[Project]:
        return self._list(owner_id, trashed=True)

    def get_owned(
        self, project_id: str, owner_id: str, *, include_deleted: bool = False
    ) -> Optional[Project]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM projects WHERE id = ? AND owner_id = ?",
                (project_id, owner_id),
            ).fetchone()
        project = self._from_row(row) if row else None
        if project is not None and project.deleted_at is not None and not include_deleted:
            return None
        return project

    def create(self, project: Project) -> Project:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                """INSERT INTO projects (id, owner_id, folder_id, title, artist,
                    description, has_score, original_filename, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                self._params(project),
            )
            self._db.conn.execute(
                "UPDATE users SET project_count = project_count + 1 WHERE id = ?",
                (project.owner_id,),
            )
            self._db.bump(project_delta=1)
        return project

    def update(self, project: Project) -> Project:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                """UPDATE projects SET folder_id = ?, title = ?, artist = ?,
                    description = ?, has_score = ?, original_filename = ?, updated_at = ?,
                    deleted_at = ?
                   WHERE id = ? AND owner_id = ?""",
                (
                    project.folder_id, project.title, project.artist, project.description,
                    1 if project.has_score else 0, project.original_filename,
                    _iso(project.updated_at),
                    _iso(project.deleted_at) if project.deleted_at else None,
                    project.id, project.owner_id,
                ),
            )
        return project

    def delete(self, project: Project) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "DELETE FROM projects WHERE id = ? AND owner_id = ?",
                (project.id, project.owner_id),
            )
            self._db.conn.execute(
                "UPDATE users SET project_count = project_count - 1 WHERE id = ?",
                (project.owner_id,),
            )
            self._db.bump(project_delta=-1)

    def reassign_folder(
        self, from_folder_id: str, to_folder_id: Optional[str], owner_id: str
    ) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "UPDATE projects SET folder_id = ? WHERE owner_id = ? AND folder_id = ?",
                (to_folder_id, owner_id, from_folder_id),
            )


class _VersionRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def put(self, version: ScoreVersion) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT OR REPLACE INTO score_versions (id, project_id, created_at, data) VALUES (?, ?, ?, ?)",
                (version.id, version.project_id, _iso(version.created_at), version.model_dump_json()),
            )

    def list_for_project(self, project_id: str) -> list[ScoreVersion]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT data FROM score_versions WHERE project_id = ? ORDER BY created_at DESC, id DESC",
                (project_id,),
            ).fetchall()
        return [ScoreVersion.model_validate_json(r["data"]) for r in rows]

    def get(self, project_id: str, version_id: str) -> Optional[ScoreVersion]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT data FROM score_versions WHERE project_id = ? AND id = ?",
                (project_id, version_id),
            ).fetchone()
        return ScoreVersion.model_validate_json(row["data"]) if row else None

    def delete(self, version: ScoreVersion) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM score_versions WHERE id = ?", (version.id,))

    def delete_for_project(self, project_id: str) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM score_versions WHERE project_id = ?", (project_id,))


class _EventRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> LoginEvent:
        return LoginEvent(
            id=r["id"],
            user_id=r["user_id"],
            email=r["email"] or "",
            created_at=_dt(r["created_at"]),
        )

    def record_login(self, event: LoginEvent) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT INTO login_events (id, user_id, email, created_at) VALUES (?, ?, ?, ?)",
                (event.id, event.user_id, event.email, _iso(event.created_at)),
            )

    def last_login_for(self, user_id: str) -> Optional[LoginEvent]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM login_events WHERE user_id = ? ORDER BY id DESC LIMIT 1",
                (user_id,),
            ).fetchone()
        return self._from_row(row) if row else None

    def recent_logins(self, limit: int = 20) -> list[LoginEvent]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM login_events ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._from_row(r) for r in rows]


class _ResetTokenRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def create(self, token: PasswordResetToken) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT OR REPLACE INTO reset_tokens (token, user_id, email, expires_at) "
                "VALUES (?, ?, ?, ?)",
                (token.token, token.user_id, token.email, _iso(token.expires_at)),
            )

    def get(self, token: str) -> Optional[PasswordResetToken]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM reset_tokens WHERE token = ?", (token,)
            ).fetchone()
        if not row:
            return None
        return PasswordResetToken(
            token=row["token"], user_id=row["user_id"], email=row["email"],
            expires_at=_dt(row["expires_at"]),
        )

    def delete(self, token: str) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM reset_tokens WHERE token = ?", (token,))


class _InvitationRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> Invitation:
        return Invitation(
            email=r["email"], token_hash=r["token_hash"], role=normalize_role(r["role"]),
            invited_by=r["invited_by"] or "", created_at=_dt(r["created_at"]),
            expires_at=_dt(r["expires_at"]),
        )

    def put(self, invitation: Invitation) -> Invitation:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT OR REPLACE INTO invitations "
                "(email_key, email, token_hash, role, invited_by, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (_email_key(invitation.email), invitation.email, invitation.token_hash,
                 invitation.role, invitation.invited_by, _iso(invitation.created_at),
                 _iso(invitation.expires_at)),
            )
        return invitation

    def get(self, email: str) -> Optional[Invitation]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM invitations WHERE email_key = ?", (_email_key(email),)
            ).fetchone()
        return self._from_row(row) if row else None

    def delete(self, email: str) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "DELETE FROM invitations WHERE email_key = ?", (_email_key(email),)
            )

    def list_all(self) -> list[Invitation]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM invitations ORDER BY created_at DESC"
            ).fetchall()
        return [self._from_row(r) for r in rows]


class _ApiTokenRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> ApiToken:
        return ApiToken(
            id=r["id"], user_id=r["user_id"], name=r["name"], token_hash=r["token_hash"],
            prefix=r["prefix"], scopes=json.loads(r["scopes"] or "[]"),
            created_at=_dt(r["created_at"]), expires_at=_dt(r["expires_at"]),
            last_used_at=_dt(r["last_used_at"]),
        )

    def create(self, token: ApiToken) -> ApiToken:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT INTO api_tokens (token_hash, id, user_id, name, prefix, scopes, "
                "created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (token.token_hash, token.id, token.user_id, token.name, token.prefix,
                 json.dumps(token.scopes), _iso(token.created_at), _iso(token.expires_at),
                 _iso(token.last_used_at)),
            )
        return token

    def list_for_user(self, user_id: str) -> list[ApiToken]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, id DESC",
                (user_id,),
            ).fetchall()
        return [self._from_row(r) for r in rows]

    def get_by_hash(self, token_hash: str) -> Optional[ApiToken]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM api_tokens WHERE token_hash = ?", (token_hash,)
            ).fetchone()
        return self._from_row(row) if row else None

    def delete(self, token: ApiToken) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM api_tokens WHERE token_hash = ?", (token.token_hash,))

    def delete_for_user(self, user_id: str) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM api_tokens WHERE user_id = ?", (user_id,))

    def touch(self, token: ApiToken) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?",
                (_iso(token.last_used_at), token.token_hash),
            )


class _McpLogRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def record(self, call: McpCall) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT INTO mcp_calls (id, user_id, email, token_id, token_name, tool, ok, "
                "error, duration_ms, chars, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (call.id, call.user_id, call.email, call.token_id, call.token_name, call.tool,
                 int(call.ok), call.error, call.duration_ms, call.chars, _iso(call.created_at)),
            )

    def recent(self, limit: int = 100) -> list[McpCall]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM mcp_calls ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [
            McpCall(
                id=r["id"], user_id=r["user_id"], email=r["email"], token_id=r["token_id"],
                token_name=r["token_name"], tool=r["tool"], ok=bool(r["ok"]), error=r["error"],
                duration_ms=r["duration_ms"], chars=r["chars"], created_at=_dt(r["created_at"]),
            )
            for r in rows
        ]


class _OAuthRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def _exec(self, sql: str, params: tuple) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(sql, params)

    def _one(self, sql: str, params: tuple):
        with self._db.lock:
            return self._db.conn.execute(sql, params).fetchone()

    def put_client(self, client: OAuthClient) -> None:
        self._exec("INSERT OR REPLACE INTO oauth_clients (client_id, data) VALUES (?, ?)",
                   (client.client_id, client.model_dump_json()))

    def get_client(self, client_id: str) -> Optional[OAuthClient]:
        row = self._one("SELECT data FROM oauth_clients WHERE client_id = ?", (client_id,))
        return OAuthClient.model_validate_json(row["data"]) if row else None

    def put_code(self, code: OAuthCode) -> None:
        self._exec("INSERT INTO oauth_codes (code_hash, data) VALUES (?, ?)",
                   (code.code_hash, code.model_dump_json()))

    def take_code(self, code_hash: str) -> Optional[OAuthCode]:
        with self._db.lock, self._db.conn:
            row = self._db.conn.execute(
                "SELECT data FROM oauth_codes WHERE code_hash = ?", (code_hash,)
            ).fetchone()
            if row is None:
                return None
            self._db.conn.execute("DELETE FROM oauth_codes WHERE code_hash = ?", (code_hash,))
        return OAuthCode.model_validate_json(row["data"])

    def put_grant(self, grant: OAuthGrant) -> None:
        self._exec("INSERT OR REPLACE INTO oauth_grants (id, user_id, created_at, data) VALUES (?, ?, ?, ?)",
                   (grant.id, grant.user_id, _iso(grant.created_at), grant.model_dump_json()))

    def get_grant(self, user_id: str, grant_id: str) -> Optional[OAuthGrant]:
        row = self._one("SELECT data FROM oauth_grants WHERE id = ? AND user_id = ?", (grant_id, user_id))
        return OAuthGrant.model_validate_json(row["data"]) if row else None

    def list_grants(self, user_id: str) -> list[OAuthGrant]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT data FROM oauth_grants WHERE user_id = ? ORDER BY created_at DESC", (user_id,)
            ).fetchall()
        return [OAuthGrant.model_validate_json(r["data"]) for r in rows]

    def delete_grant(self, grant: OAuthGrant) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM oauth_grants WHERE id = ?", (grant.id,))
            self._db.conn.execute("DELETE FROM oauth_refresh WHERE grant_id = ?", (grant.id,))

    def touch_grant(self, grant: OAuthGrant) -> None:
        self._exec("UPDATE oauth_grants SET data = ? WHERE id = ?", (grant.model_dump_json(), grant.id))

    def put_refresh(self, token: OAuthRefreshToken) -> None:
        self._exec("INSERT INTO oauth_refresh (token_hash, grant_id, used_at, data) VALUES (?, ?, NULL, ?)",
                   (token.token_hash, token.grant_id, token.model_dump_json(exclude={"used_at"})))

    def get_refresh(self, token_hash: str) -> Optional[OAuthRefreshToken]:
        row = self._one("SELECT used_at, data FROM oauth_refresh WHERE token_hash = ?", (token_hash,))
        if row is None:
            return None
        token = OAuthRefreshToken.model_validate_json(row["data"])
        token.used_at = _dt(row["used_at"])
        return token

    def mark_refresh_used(self, token_hash: str, used_at: datetime) -> bool:
        with self._db.lock, self._db.conn:
            cur = self._db.conn.execute(
                "UPDATE oauth_refresh SET used_at = ? WHERE token_hash = ? AND used_at IS NULL",
                (_iso(used_at), token_hash),
            )
        return cur.rowcount == 1


class _AuditRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def record(self, event: AuditEvent) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("INSERT INTO audit_events (id, data) VALUES (?, ?)",
                                  (event.id, event.model_dump_json()))

    def recent(self, limit: int = 100) -> list[AuditEvent]:
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT data FROM audit_events ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [AuditEvent.model_validate_json(r["data"]) for r in rows]


class _ContactRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def create(self, message: ContactMessage) -> ContactMessage:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                "INSERT INTO contacts (id, name, email, subject, body, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (message.id, message.name, message.email, message.subject,
                 message.body, _iso(message.created_at)),
            )
        return message

    def list_recent(
        self, limit: int = 50, cursor: Optional[str] = None
    ) -> tuple[list[ContactMessage], Optional[str]]:
        offset = _decode_cursor(cursor)
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM contacts ORDER BY id DESC LIMIT ? OFFSET ?",
                (limit + 1, offset),
            ).fetchall()
        msgs = [
            ContactMessage(
                id=r["id"], name=r["name"], email=r["email"],
                subject=r["subject"] or "", body=r["body"] or "",
                created_at=_dt(r["created_at"]),
            )
            for r in rows[:limit]
        ]
        next_cursor = _encode_cursor(offset + limit) if len(rows) > limit else None
        return msgs, next_cursor


class _StatsRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    def bump(
        self, user_delta: int = 0, project_delta: int = 0,
        role_deltas: Optional[dict[str, int]] = None,
    ) -> None:
        with self._db.lock, self._db.conn:
            self._db.bump(user_delta=user_delta, project_delta=project_delta, role_deltas=role_deltas)

    def get(self) -> GlobalStats:
        with self._db.lock:
            row = self._db.conn.execute("SELECT * FROM stats WHERE pk = 'GLOBAL'").fetchone()
        if not row:
            return GlobalStats()
        return GlobalStats(
            user_count=int(row["user_count"] or 0),
            project_count=int(row["project_count"] or 0),
            users_admin=int(row["users_admin"] or 0),
            users_standard=int(row["users_standard"] or 0),
            users_pro=int(row["users_pro"] or 0),
        )

    def recompute(self) -> GlobalStats:
        with self._db.lock, self._db.conn:
            stats = GlobalStats()
            for role, count in self._db.conn.execute(
                "SELECT role, COUNT(*) AS c FROM users GROUP BY role"
            ).fetchall():
                stats.user_count += count
                attr = f"users_{normalize_role(role)}"
                setattr(stats, attr, getattr(stats, attr) + count)
            stats.project_count = self._db.conn.execute(
                "SELECT COUNT(*) FROM projects"
            ).fetchone()[0]
            self._db.conn.execute(
                """UPDATE stats SET user_count = ?, project_count = ?, users_admin = ?,
                    users_standard = ?, users_pro = ? WHERE pk = 'GLOBAL'""",
                (stats.user_count, stats.project_count, stats.users_admin,
                 stats.users_standard, stats.users_pro),
            )
        return stats


class _JobRepository:
    def __init__(self, db: "_Db"):
        self._db = db

    @staticmethod
    def _from_row(r: sqlite3.Row) -> AudioJob:
        return AudioJob(
            id=r["id"],
            owner_id=r["owner_id"],
            kind=r["kind"],
            engine=r["engine"],
            status=r["status"],
            source_kind=r["source_kind"],
            source_ref=r["source_ref"] or "",
            input_filename=r["input_filename"] or "",
            params=json.loads(r["params"] or "{}"),
            outputs=json.loads(r["outputs"] or "[]"),
            result=json.loads(r["result"] or "{}"),
            error=r["error"] or "",
            logs=r["logs"] or "",
            created_at=_dt(r["created_at"]),
            updated_at=_dt(r["updated_at"]),
        )

    @staticmethod
    def _params(j: AudioJob) -> dict:
        return {
            "id": j.id, "owner_id": j.owner_id, "kind": j.kind, "engine": j.engine,
            "status": j.status, "source_kind": j.source_kind, "source_ref": j.source_ref,
            "input_filename": j.input_filename, "params": json.dumps(j.params or {}),
            "outputs": json.dumps(j.outputs or []), "result": json.dumps(j.result or {}),
            "error": j.error, "logs": j.logs,
            "created_at": _iso(j.created_at), "updated_at": _iso(j.updated_at),
        }

    def create(self, job: AudioJob) -> AudioJob:
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                """INSERT INTO audio_jobs (id, owner_id, kind, engine, status, source_kind,
                    source_ref, input_filename, params, outputs, result, error, logs,
                    created_at, updated_at)
                   VALUES (:id, :owner_id, :kind, :engine, :status, :source_kind, :source_ref,
                    :input_filename, :params, :outputs, :result, :error, :logs,
                    :created_at, :updated_at)""",
                self._params(job),
            )
        return job

    def get_owned(self, job_id: str, owner_id: str) -> Optional[AudioJob]:
        with self._db.lock:
            row = self._db.conn.execute(
                "SELECT * FROM audio_jobs WHERE id = ? AND owner_id = ?", (job_id, owner_id)
            ).fetchone()
        return self._from_row(row) if row else None

    def list_for_owner(
        self, owner_id: str, limit: int = 50, cursor: Optional[str] = None
    ) -> tuple[list[AudioJob], Optional[str]]:
        offset = _decode_cursor(cursor)
        with self._db.lock:
            rows = self._db.conn.execute(
                "SELECT * FROM audio_jobs WHERE owner_id = ? ORDER BY id DESC LIMIT ? OFFSET ?",
                (owner_id, limit + 1, offset),
            ).fetchall()
        jobs = [self._from_row(r) for r in rows[:limit]]
        next_cursor = _encode_cursor(offset + limit) if len(rows) > limit else None
        return jobs, next_cursor

    def update(self, job: AudioJob) -> AudioJob:
        params = self._params(job)
        with self._db.lock, self._db.conn:
            self._db.conn.execute(
                """UPDATE audio_jobs SET status=:status, source_ref=:source_ref,
                    input_filename=:input_filename, params=:params, outputs=:outputs,
                    result=:result, error=:error, logs=:logs, updated_at=:updated_at
                   WHERE id=:id""",
                params,
            )
        return job

    def delete(self, job: AudioJob) -> None:
        with self._db.lock, self._db.conn:
            self._db.conn.execute("DELETE FROM audio_jobs WHERE id = ?", (job.id,))

    def claim_next(self) -> Optional[AudioJob]:
        # Toma atómica del job más antiguo en cola (queued → running).
        with self._db.lock, self._db.conn:
            row = self._db.conn.execute(
                "SELECT * FROM audio_jobs WHERE status = 'queued' ORDER BY id ASC LIMIT 1"
            ).fetchone()
            if not row:
                return None
            job = self._from_row(row)
            job.status = "running"
            job.updated_at = utcnow()
            cur = self._db.conn.execute(
                "UPDATE audio_jobs SET status='running', updated_at=? WHERE id=? AND status='queued'",
                (_iso(job.updated_at), job.id),
            )
            if cur.rowcount == 0:
                return None  # otro worker lo tomó primero
        return job


# ── Conexión / contenedor ────────────────────────────────────────
class _Db:
    """Conexión SQLite compartida + lock. `bump` actualiza contadores agregados.

    Los métodos `bump` y `recompute` asumen que el caller ya tiene el lock y una
    transacción abierta (se invocan dentro de `with self._db.lock, self._db.conn`).
    """

    # Sufijos válidos de columna por rol (defensa frente a roles inesperados).
    _ROLE_COLUMNS = {"admin", "standard", "pro"}

    def __init__(self, path: Path):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.lock = threading.Lock()
        with self.conn:
            self.conn.executescript(_SCHEMA)
            self._migrate()

    def _migrate(self) -> None:
        """Ajusta BDs creadas con esquemas anteriores."""
        project_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(projects)")}
        if "deleted_at" not in project_cols:
            self.conn.execute("ALTER TABLE projects ADD COLUMN deleted_at TEXT")
        user_cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(users)")}
        if "session_version" not in user_cols:
            self.conn.execute("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0")
        # Roles antiguos free/invited → standard.
        cols = {r["name"] for r in self.conn.execute("PRAGMA table_info(stats)")}
        if "users_standard" not in cols:
            self.conn.execute("ALTER TABLE stats ADD COLUMN users_standard INTEGER NOT NULL DEFAULT 0")
            legacy = " + ".join(c for c in ("users_free", "users_invited") if c in cols)
            if legacy:
                self.conn.execute(f"UPDATE stats SET users_standard = {legacy}")
        self.conn.execute("UPDATE users SET role = 'standard' WHERE role IN ('free', 'invited')")

    def bump(
        self, user_delta: int = 0, project_delta: int = 0,
        role_deltas: Optional[dict[str, int]] = None,
    ) -> None:
        sets, params = [], []
        if user_delta:
            sets.append("user_count = user_count + ?")
            params.append(user_delta)
        if project_delta:
            sets.append("project_count = project_count + ?")
            params.append(project_delta)
        for role, delta in (role_deltas or {}).items():
            if not delta or role not in self._ROLE_COLUMNS:
                continue
            sets.append(f"users_{role} = users_{role} + ?")
            params.append(delta)
        if not sets:
            return
        self.conn.execute(
            f"UPDATE stats SET {', '.join(sets)} WHERE pk = 'GLOBAL'", params
        )


class SqliteRepositories:
    """Implementación de `Repositories` (app/db/base.py) sobre SQLite."""

    def __init__(self, path: Path) -> None:
        db = _Db(path)
        self.users = _UserRepository(db)
        self.folders = _FolderRepository(db)
        self.projects = _ProjectRepository(db)
        self.versions = _VersionRepository(db)
        self.events = _EventRepository(db)
        self.reset_tokens = _ResetTokenRepository(db)
        self.invitations = _InvitationRepository(db)
        self.api_tokens = _ApiTokenRepository(db)
        self.mcp_log = _McpLogRepository(db)
        self.oauth = _OAuthRepository(db)
        self.audit = _AuditRepository(db)
        self.contacts = _ContactRepository(db)
        self.stats = _StatsRepository(db)
        self.jobs = _JobRepository(db)

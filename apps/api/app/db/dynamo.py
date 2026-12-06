"""Backend de datos: DynamoDB single-table.

Una sola tabla (`settings.dynamodb_table`) con clave compuesta pk/sk y dos GSI:

  GSI1 (gsi1pk, gsi1sk): listar usuarios para admin (gsi1pk="USERS") y logins
                          recientes globales (gsi1pk="LOGINS").
  GSI3 (gsi3pk, gsi3sk): proyectos por carpeta (sparse) → reassign_folder.

Tipos de item (atributo `type`):
  user            pk=USER#{id}            sk=PROFILE
  email_index     pk=EMAIL#{email}        sk=EMAIL        → user_id (unicidad email)
  google_index    pk=GOOGLE#{sub}         sk=GOOGLE       → user_id
  folder          pk=USER#{owner}         sk=FOLDER#{id}
  project         pk=USER#{owner}         sk=PROJECT#{id}
  login_event     pk=USER#{uid}           sk=LOGIN#{ulid}
  reset_token     pk=RESET#{token}        sk=RESET        (TTL nativo)
  invitation      pk=INVITE#{email}       sk=INVITE       (TTL nativo; GSI1 "INVITES")
  api_token       pk=PAT#{hash}           sk=PAT          (GSI1 "PATS#{uid}"; TTL si caduca)
  mcp_call        pk=MCPLOG               sk={ulid}       (TTL nativo)
  oauth_client    pk=OCLIENT#{client_id}  sk=CLIENT       (TTL: caduca si no se usa)
  oauth_code      pk=OCODE#{hash}         sk=CODE         (TTL nativo; minutos)
  oauth_grant     pk=USER#{uid}           sk=GRANT#{id}
  oauth_refresh   pk=ORT#{hash}           sk=RT           (TTL nativo)
  audit           pk=AUDIT                sk={ulid}       (TTL nativo)
  contact         pk=CONTACT              sk=MSG#{ulid}
  stats           pk=STATS                sk=GLOBAL       (contadores ADD)
"""

from __future__ import annotations

import base64
import json
import time
from datetime import datetime
from decimal import Decimal
from functools import lru_cache
from typing import Optional

from boto3.dynamodb.conditions import Attr, Key

from ..config import get_settings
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
)


# ── Cliente / tabla ──────────────────────────────────────────────
@lru_cache
def _table():
    import boto3

    s = get_settings()
    kwargs: dict = {"region_name": s.aws_region}
    if s.dynamodb_endpoint_url:
        kwargs["endpoint_url"] = s.dynamodb_endpoint_url
    # DynamoDB Local exige credenciales aunque las ignore; usamos dummies si faltan.
    kwargs["aws_access_key_id"] = s.aws_access_key or "local"
    kwargs["aws_secret_access_key"] = s.aws_secret_key or "local"
    resource = boto3.resource("dynamodb", **kwargs)
    return resource.Table(s.dynamodb_table)


# ── Helpers de (de)serialización ─────────────────────────────────
def _iso(dt) -> Optional[str]:
    return dt.isoformat() if isinstance(dt, datetime) else dt


def _dt(value):
    return datetime.fromisoformat(value) if isinstance(value, str) else value


def _int(value) -> int:
    if isinstance(value, (Decimal, float, int)):
        return int(value)
    return 0


def _email_key(email: str) -> str:
    return email.strip().lower()


def _query_all(table, **kwargs) -> list[dict]:
    """`query` siguiendo la paginación: DynamoDB corta cada respuesta en 1 MB, así
    que un solo `query` trunca en silencio los listados grandes."""
    items: list[dict] = []
    while True:
        resp = table.query(**kwargs)
        items.extend(resp.get("Items", []))
        last = resp.get("LastEvaluatedKey")
        if not last:
            return items
        kwargs["ExclusiveStartKey"] = last


# ── User ─────────────────────────────────────────────────────────
def _user_item(u: User) -> dict:
    item = {
        "pk": f"USER#{u.id}",
        "sk": "PROFILE",
        "type": "user",
        "gsi1pk": "USERS",
        "gsi1sk": f"{u.role}#{_iso(u.created_at)}#{u.id}",
        "id": u.id,
        "email": u.email,
        "hashed_password": u.hashed_password,
        "display_name": u.display_name,
        "role": u.role,
        "author_name": u.author_name,
        "first_name": u.first_name,
        "last_name": u.last_name,
        "location": u.location,
        "theme": u.theme,
        "preferences": json.dumps(u.preferences or {}),
        "project_count": int(u.project_count or 0),
        "session_version": int(u.session_version or 0),
        "created_at": _iso(u.created_at),
    }
    if u.google_sub:
        item["google_sub"] = u.google_sub
    return item


def _user_from_item(it: dict) -> User:
    prefs = it.get("preferences")
    return User(
        id=it["id"],
        email=it["email"],
        hashed_password=it.get("hashed_password", ""),
        display_name=it.get("display_name", ""),
        role=it.get("role", "standard"),
        author_name=it.get("author_name", ""),
        first_name=it.get("first_name", ""),
        last_name=it.get("last_name", ""),
        location=it.get("location", ""),
        theme=it.get("theme", "normal"),
        preferences=json.loads(prefs) if isinstance(prefs, str) else (prefs or {}),
        google_sub=it.get("google_sub"),
        project_count=_int(it.get("project_count", 0)),
        session_version=_int(it.get("session_version", 0)),
        created_at=_dt(it.get("created_at")),
    )


class _DynamoUserRepository:
    def __init__(self, table):
        self._t = table

    def get_by_id(self, user_id: str) -> Optional[User]:
        resp = self._t.get_item(Key={"pk": f"USER#{user_id}", "sk": "PROFILE"})
        item = resp.get("Item")
        return _user_from_item(item) if item else None

    def _resolve_index(self, pk: str, sk: str) -> Optional[User]:
        resp = self._t.get_item(Key={"pk": pk, "sk": sk})
        item = resp.get("Item")
        if not item:
            return None
        return self.get_by_id(item["user_id"])

    def get_by_email(self, email: str) -> Optional[User]:
        return self._resolve_index(f"EMAIL#{_email_key(email)}", "EMAIL")

    def get_by_google_sub(self, sub: str) -> Optional[User]:
        return self._resolve_index(f"GOOGLE#{sub}", "GOOGLE")

    def create(self, user: User) -> User:
        email_pk = f"EMAIL#{_email_key(user.email)}"
        # El item-índice de email garantiza unicidad de forma atómica.
        try:
            self._t.put_item(
                Item={"pk": email_pk, "sk": "EMAIL", "type": "email_index", "user_id": user.id, "email": user.email},
                ConditionExpression=Attr("pk").not_exists(),
            )
        except self._t.meta.client.exceptions.ConditionalCheckFailedException as exc:
            raise ValueError("email_exists") from exc

        self._t.put_item(Item=_user_item(user))
        if user.google_sub:
            self._t.put_item(
                Item={"pk": f"GOOGLE#{user.google_sub}", "sk": "GOOGLE", "type": "google_index", "user_id": user.id, "email": user.email}
            )
        _stats_bump(self._t, user_delta=1, role_deltas={user.role: 1})
        return user

    def update(self, user: User, *, previous_email: Optional[str] = None) -> User:
        if previous_email and _email_key(previous_email) != _email_key(user.email):
            new_pk = f"EMAIL#{_email_key(user.email)}"
            try:
                self._t.put_item(
                    Item={"pk": new_pk, "sk": "EMAIL", "type": "email_index", "user_id": user.id, "email": user.email},
                    ConditionExpression=Attr("pk").not_exists(),
                )
            except self._t.meta.client.exceptions.ConditionalCheckFailedException as exc:
                raise ValueError("email_exists") from exc
            self._t.delete_item(Key={"pk": f"EMAIL#{_email_key(previous_email)}", "sk": "EMAIL"})
        self._t.put_item(Item=_user_item(user))
        if user.google_sub:
            self._t.put_item(
                Item={"pk": f"GOOGLE#{user.google_sub}", "sk": "GOOGLE", "type": "google_index", "user_id": user.id, "email": user.email}
            )
        return user

    def delete(self, user: User) -> None:
        # Borra todos los items bajo USER#{id} (perfil, carpetas, proyectos, logins).
        items = _query_all(self._t, KeyConditionExpression=Key("pk").eq(f"USER#{user.id}"))
        with self._t.batch_writer() as batch:
            for it in items:
                batch.delete_item(Key={"pk": it["pk"], "sk": it["sk"]})
        self._t.delete_item(Key={"pk": f"EMAIL#{_email_key(user.email)}", "sk": "EMAIL"})
        if user.google_sub:
            self._t.delete_item(Key={"pk": f"GOOGLE#{user.google_sub}", "sk": "GOOGLE"})
        _DynamoApiTokenRepository(self._t).delete_for_user(user.id)
        _stats_bump(
            self._t,
            user_delta=-1,
            project_delta=-int(user.project_count or 0),
            role_deltas={user.role: -1},
        )

    def list_all(self, limit: int = 50, cursor: Optional[str] = None) -> tuple[list[User], Optional[str]]:
        kwargs: dict = {
            "IndexName": "GSI1",
            "KeyConditionExpression": Key("gsi1pk").eq("USERS"),
            "Limit": limit,
        }
        if cursor:
            kwargs["ExclusiveStartKey"] = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
        resp = self._t.query(**kwargs)
        users = [_user_from_item(it) for it in resp.get("Items", [])]
        last = resp.get("LastEvaluatedKey")
        next_cursor = base64.urlsafe_b64encode(json.dumps(last).encode()).decode() if last else None
        return users, next_cursor


# ── Folder ───────────────────────────────────────────────────────
def _folder_item(f: Folder) -> dict:
    item = {
        "pk": f"USER#{f.owner_id}",
        "sk": f"FOLDER#{f.id}",
        "type": "folder",
        "id": f.id,
        "owner_id": f.owner_id,
        "name": f.name,
        "created_at": _iso(f.created_at),
    }
    if f.parent_id:
        item["parent_id"] = f.parent_id
    return item


def _folder_from_item(it: dict) -> Folder:
    return Folder(
        id=it["id"],
        owner_id=it["owner_id"],
        name=it.get("name", ""),
        parent_id=it.get("parent_id"),
        created_at=_dt(it.get("created_at")),
    )


class _DynamoFolderRepository:
    def __init__(self, table):
        self._t = table

    def list_for_owner(self, owner_id: str) -> list[Folder]:
        items = _query_all(
            self._t,
            KeyConditionExpression=Key("pk").eq(f"USER#{owner_id}") & Key("sk").begins_with("FOLDER#"),
        )
        folders = [_folder_from_item(it) for it in items]
        folders.sort(key=lambda f: f.name.lower())
        return folders

    def get_owned(self, folder_id: str, owner_id: str) -> Optional[Folder]:
        resp = self._t.get_item(Key={"pk": f"USER#{owner_id}", "sk": f"FOLDER#{folder_id}"})
        item = resp.get("Item")
        return _folder_from_item(item) if item else None

    def create(self, folder: Folder) -> Folder:
        self._t.put_item(Item=_folder_item(folder))
        return folder

    def update(self, folder: Folder) -> Folder:
        self._t.put_item(Item=_folder_item(folder))
        return folder

    def delete(self, folder: Folder) -> None:
        self._t.delete_item(Key={"pk": f"USER#{folder.owner_id}", "sk": f"FOLDER#{folder.id}"})


# ── Project ──────────────────────────────────────────────────────
def _project_item(p: Project) -> dict:
    item = {
        "pk": f"USER#{p.owner_id}",
        "sk": f"PROJECT#{p.id}",
        "type": "project",
        "id": p.id,
        "owner_id": p.owner_id,
        "title": p.title,
        "artist": p.artist,
        "description": p.description,
        "has_score": bool(p.has_score),
        "created_at": _iso(p.created_at),
        "updated_at": _iso(p.updated_at),
    }
    if p.original_filename:
        item["original_filename"] = p.original_filename
    if p.deleted_at:
        item["deleted_at"] = _iso(p.deleted_at)
    if p.folder_id:
        item["folder_id"] = p.folder_id
        # GSI3 sparse: solo proyectos con carpeta participan.
        item["gsi3pk"] = f"USER#{p.owner_id}#FOLDER#{p.folder_id}"
        item["gsi3sk"] = p.id
    return item


def _project_from_item(it: dict) -> Project:
    return Project(
        id=it["id"],
        owner_id=it["owner_id"],
        folder_id=it.get("folder_id"),
        title=it.get("title", ""),
        artist=it.get("artist", ""),
        description=it.get("description", ""),
        has_score=bool(it.get("has_score", False)),
        original_filename=it.get("original_filename"),
        created_at=_dt(it.get("created_at")),
        updated_at=_dt(it.get("updated_at")),
        deleted_at=_dt(it["deleted_at"]) if it.get("deleted_at") else None,
    )


class _DynamoProjectRepository:
    def __init__(self, table):
        self._t = table

    def _all(self, owner_id: str) -> list[Project]:
        items = _query_all(
            self._t,
            KeyConditionExpression=Key("pk").eq(f"USER#{owner_id}") & Key("sk").begins_with("PROJECT#"),
        )
        projects = [_project_from_item(it) for it in items]
        projects.sort(key=lambda p: _iso(p.updated_at) or "", reverse=True)
        return projects

    def list_for_owner(self, owner_id: str) -> list[Project]:
        return [p for p in self._all(owner_id) if p.deleted_at is None]

    def list_trashed(self, owner_id: str) -> list[Project]:
        return [p for p in self._all(owner_id) if p.deleted_at is not None]

    def get_owned(
        self, project_id: str, owner_id: str, *, include_deleted: bool = False
    ) -> Optional[Project]:
        resp = self._t.get_item(Key={"pk": f"USER#{owner_id}", "sk": f"PROJECT#{project_id}"})
        item = resp.get("Item")
        project = _project_from_item(item) if item else None
        if project is not None and project.deleted_at is not None and not include_deleted:
            return None
        return project

    def create(self, project: Project) -> Project:
        self._t.put_item(Item=_project_item(project))
        self._t.update_item(
            Key={"pk": f"USER#{project.owner_id}", "sk": "PROFILE"},
            UpdateExpression="ADD project_count :one",
            ExpressionAttributeValues={":one": 1},
        )
        _stats_bump(self._t, project_delta=1)
        return project

    def update(self, project: Project) -> Project:
        self._t.put_item(Item=_project_item(project))
        return project

    def delete(self, project: Project) -> None:
        self._t.delete_item(Key={"pk": f"USER#{project.owner_id}", "sk": f"PROJECT#{project.id}"})
        self._t.update_item(
            Key={"pk": f"USER#{project.owner_id}", "sk": "PROFILE"},
            UpdateExpression="ADD project_count :neg",
            ExpressionAttributeValues={":neg": -1},
        )
        _stats_bump(self._t, project_delta=-1)

    def reassign_folder(
        self, from_folder_id: str, to_folder_id: Optional[str], owner_id: str
    ) -> None:
        items = _query_all(
            self._t,
            IndexName="GSI3",
            KeyConditionExpression=Key("gsi3pk").eq(f"USER#{owner_id}#FOLDER#{from_folder_id}"),
        )
        for it in items:
            project = _project_from_item(it)
            project.folder_id = to_folder_id
            self._t.put_item(Item=_project_item(project))


# ── Versiones de partitura ───────────────────────────────────────
#   pk = PVER#{project_id}   sk = VER#{created_at ISO}#{id}   data = JSON del modelo
# La sk empieza por la fecha: el orden de la consulta es el cronológico.
class _DynamoVersionRepository:
    def __init__(self, table):
        self._t = table

    @staticmethod
    def _sk(v: ScoreVersion) -> str:
        return f"VER#{_iso(v.created_at)}#{v.id}"

    def put(self, version: ScoreVersion) -> None:
        self._t.put_item(
            Item={
                "pk": f"PVER#{version.project_id}",
                "sk": self._sk(version),
                "type": "score_version",
                "id": version.id,
                "data": version.model_dump_json(),
            }
        )

    def list_for_project(self, project_id: str) -> list[ScoreVersion]:
        items = _query_all(
            self._t,
            KeyConditionExpression=Key("pk").eq(f"PVER#{project_id}") & Key("sk").begins_with("VER#"),
            ScanIndexForward=False,
        )
        return [ScoreVersion.model_validate_json(it["data"]) for it in items]

    def get(self, project_id: str, version_id: str) -> Optional[ScoreVersion]:
        return next((v for v in self.list_for_project(project_id) if v.id == version_id), None)

    def delete(self, version: ScoreVersion) -> None:
        self._t.delete_item(Key={"pk": f"PVER#{version.project_id}", "sk": self._sk(version)})

    def delete_for_project(self, project_id: str) -> None:
        items = _query_all(
            self._t,
            KeyConditionExpression=Key("pk").eq(f"PVER#{project_id}"),
            ProjectionExpression="pk, sk",
        )
        with self._t.batch_writer() as batch:
            for it in items:
                batch.delete_item(Key={"pk": it["pk"], "sk": it["sk"]})


# ── Eventos de login ─────────────────────────────────────────────
class _DynamoEventRepository:
    def __init__(self, table):
        self._t = table

    def record_login(self, event: LoginEvent) -> None:
        ts = event.id  # ULID → orden cronológico
        self._t.put_item(
            Item={
                "pk": f"USER#{event.user_id}",
                "sk": f"LOGIN#{ts}",
                "type": "login_event",
                "gsi1pk": "LOGINS",
                "gsi1sk": ts,
                "id": event.id,
                "user_id": event.user_id,
                "email": event.email,
                **({"ip": event.ip} if event.ip else {}),
                "created_at": _iso(event.created_at),
            }
        )

    def last_login_for(self, user_id: str) -> Optional[LoginEvent]:
        resp = self._t.query(
            KeyConditionExpression=Key("pk").eq(f"USER#{user_id}") & Key("sk").begins_with("LOGIN#"),
            ScanIndexForward=False,
            Limit=1,
        )
        items = resp.get("Items", [])
        return self._login_from_item(items[0]) if items else None

    def recent_logins(self, limit: int = 20) -> list[LoginEvent]:
        resp = self._t.query(
            IndexName="GSI1",
            KeyConditionExpression=Key("gsi1pk").eq("LOGINS"),
            ScanIndexForward=False,
            Limit=limit,
        )
        return [self._login_from_item(it) for it in resp.get("Items", [])]

    @staticmethod
    def _login_from_item(it: dict) -> LoginEvent:
        return LoginEvent(
            id=it["id"],
            user_id=it["user_id"],
            email=it.get("email", ""),
            ip=it.get("ip"),
            created_at=_dt(it.get("created_at")),
        )


# ── Tokens de reseteo ────────────────────────────────────────────
class _DynamoResetTokenRepository:
    def __init__(self, table):
        self._t = table

    def create(self, token: PasswordResetToken) -> None:
        self._t.put_item(
            Item={
                "pk": f"RESET#{token.token}",
                "sk": "RESET",
                "type": "reset_token",
                "token": token.token,
                "user_id": token.user_id,
                "email": token.email,
                "expires_at": _iso(token.expires_at),
                "ttl": int(token.expires_at.timestamp()),
            }
        )

    def get(self, token: str) -> Optional[PasswordResetToken]:
        resp = self._t.get_item(Key={"pk": f"RESET#{token}", "sk": "RESET"})
        it = resp.get("Item")
        if not it:
            return None
        return PasswordResetToken(
            token=it["token"], user_id=it["user_id"], email=it["email"], expires_at=_dt(it["expires_at"])
        )

    def delete(self, token: str) -> None:
        self._t.delete_item(Key={"pk": f"RESET#{token}", "sk": "RESET"})


# ── Invitaciones ─────────────────────────────────────────────────
class _DynamoInvitationRepository:
    def __init__(self, table):
        self._t = table

    @staticmethod
    def _from_item(it: dict) -> Invitation:
        return Invitation(
            email=it["email"],
            token_hash=it["token_hash"],
            role=normalize_role(it.get("role")),
            invited_by=it.get("invited_by", ""),
            created_at=_dt(it.get("created_at")),
            expires_at=_dt(it["expires_at"]),
        )

    def put(self, invitation: Invitation) -> Invitation:
        self._t.put_item(
            Item={
                "pk": f"INVITE#{_email_key(invitation.email)}",
                "sk": "INVITE",
                "type": "invitation",
                "gsi1pk": "INVITES",
                "gsi1sk": f"{_iso(invitation.created_at)}#{_email_key(invitation.email)}",
                "email": invitation.email,
                "token_hash": invitation.token_hash,
                "role": invitation.role,
                "invited_by": invitation.invited_by,
                "created_at": _iso(invitation.created_at),
                "expires_at": _iso(invitation.expires_at),
                "ttl": int(invitation.expires_at.timestamp()),
            }
        )
        return invitation

    def get(self, email: str) -> Optional[Invitation]:
        resp = self._t.get_item(Key={"pk": f"INVITE#{_email_key(email)}", "sk": "INVITE"})
        it = resp.get("Item")
        return self._from_item(it) if it else None

    def delete(self, email: str) -> None:
        self._t.delete_item(Key={"pk": f"INVITE#{_email_key(email)}", "sk": "INVITE"})

    def list_all(self) -> list[Invitation]:
        items = _query_all(
            self._t,
            IndexName="GSI1",
            KeyConditionExpression=Key("gsi1pk").eq("INVITES"),
            ScanIndexForward=False,
        )
        return [self._from_item(it) for it in items]


# ── Tokens personales y registro del MCP ─────────────────────────
class _DynamoApiTokenRepository:
    """El item se guarda bajo el hash del secreto: verificar un token es un
    `get_item` con lectura consistente, y revocarlo surte efecto al instante. La
    lista por usuario va por GSI1 (consistencia eventual, solo para la pantalla)."""

    def __init__(self, table):
        self._t = table

    @staticmethod
    def _key(token_hash: str) -> dict:
        return {"pk": f"PAT#{token_hash}", "sk": "PAT"}

    @staticmethod
    def _from_item(it: dict) -> ApiToken:
        return ApiToken(
            id=it["id"],
            user_id=it["user_id"],
            name=it.get("name", ""),
            token_hash=it["token_hash"],
            prefix=it.get("prefix", ""),
            scopes=list(it.get("scopes") or []),
            created_at=_dt(it.get("created_at")),
            expires_at=_dt(it.get("expires_at")),
            last_used_at=_dt(it.get("last_used_at")),
        )

    def create(self, token: ApiToken) -> ApiToken:
        item = {
            **self._key(token.token_hash),
            "type": "api_token",
            "gsi1pk": f"PATS#{token.user_id}",
            "gsi1sk": f"{_iso(token.created_at)}#{token.id}",
            "id": token.id,
            "user_id": token.user_id,
            "name": token.name,
            "token_hash": token.token_hash,
            "prefix": token.prefix,
            "scopes": list(token.scopes),
            "created_at": _iso(token.created_at),
        }
        if token.expires_at:
            item["expires_at"] = _iso(token.expires_at)
            item["ttl"] = int(token.expires_at.timestamp())
        self._t.put_item(Item=item)
        return token

    def list_for_user(self, user_id: str) -> list[ApiToken]:
        items = _query_all(
            self._t,
            IndexName="GSI1",
            KeyConditionExpression=Key("gsi1pk").eq(f"PATS#{user_id}"),
            ScanIndexForward=False,
        )
        return [self._from_item(it) for it in items]

    def get_by_hash(self, token_hash: str) -> Optional[ApiToken]:
        resp = self._t.get_item(Key=self._key(token_hash), ConsistentRead=True)
        it = resp.get("Item")
        return self._from_item(it) if it else None

    def delete(self, token: ApiToken) -> None:
        self._t.delete_item(Key=self._key(token.token_hash))

    def delete_for_user(self, user_id: str) -> None:
        for token in self.list_for_user(user_id):
            self.delete(token)

    def touch(self, token: ApiToken) -> None:
        try:
            self._t.update_item(
                Key=self._key(token.token_hash),
                UpdateExpression="SET last_used_at = :t",
                ConditionExpression=Attr("pk").exists(),  # no resucitar uno revocado
                ExpressionAttributeValues={":t": _iso(token.last_used_at)},
            )
        except self._t.meta.client.exceptions.ConditionalCheckFailedException:
            pass


class _DynamoMcpLogRepository:
    def __init__(self, table):
        self._t = table

    def record(self, call: McpCall) -> None:
        ttl_days = get_settings().mcp_log_ttl_days
        self._t.put_item(
            Item={
                "pk": "MCPLOG",
                "sk": call.id,
                "type": "mcp_call",
                "user_id": call.user_id,
                "email": call.email,
                "token_id": call.token_id,
                "token_name": call.token_name,
                "tool": call.tool,
                "ok": call.ok,
                "error": call.error,
                "duration_ms": call.duration_ms,
                "chars": call.chars,
                "created_at": _iso(call.created_at),
                "ttl": int(call.created_at.timestamp()) + ttl_days * 86400,
            }
        )

    def recent(self, limit: int = 100) -> list[McpCall]:
        resp = self._t.query(
            KeyConditionExpression=Key("pk").eq("MCPLOG"),
            ScanIndexForward=False,
            Limit=limit,
        )
        return [
            McpCall(
                id=it["sk"],
                user_id=it.get("user_id", ""),
                email=it.get("email", ""),
                token_id=it.get("token_id", ""),
                token_name=it.get("token_name", ""),
                tool=it.get("tool", ""),
                ok=bool(it.get("ok", True)),
                error=it.get("error", ""),
                duration_ms=_int(it.get("duration_ms")),
                chars=_int(it.get("chars")),
                created_at=_dt(it.get("created_at")),
            )
            for it in resp.get("Items", [])
        ]


# ── OAuth y auditoría ────────────────────────────────────────────
# Los modelos viajan como JSON en `data`; fuera quedan solo las claves y lo que hace
# falta para condiciones atómicas o TTL.
_CLIENT_TTL_DAYS = 180
_AUDIT_TTL_DAYS = 365


def _ttl(dt: datetime) -> int:
    return int(dt.timestamp())


class _DynamoOAuthRepository:
    def __init__(self, table):
        self._t = table

    # Clientes
    def put_client(self, client: OAuthClient) -> None:
        self._t.put_item(
            Item={
                "pk": f"OCLIENT#{client.client_id}",
                "sk": "CLIENT",
                "type": "oauth_client",
                "data": client.model_dump_json(),
                # Se vuelve a guardar en cada autorización: solo caducan los que no se usan.
                "ttl": int(time.time()) + _CLIENT_TTL_DAYS * 86400,
            }
        )

    def get_client(self, client_id: str) -> Optional[OAuthClient]:
        it = self._t.get_item(Key={"pk": f"OCLIENT#{client_id}", "sk": "CLIENT"}).get("Item")
        return OAuthClient.model_validate_json(it["data"]) if it else None

    # Códigos
    def put_code(self, code: OAuthCode) -> None:
        self._t.put_item(
            Item={
                "pk": f"OCODE#{code.code_hash}",
                "sk": "CODE",
                "type": "oauth_code",
                "data": code.model_dump_json(),
                "ttl": _ttl(code.expires_at),
            }
        )

    def take_code(self, code_hash: str) -> Optional[OAuthCode]:
        # Borrar devolviendo el item: dos canjes simultáneos no pueden obtenerlo ambos.
        resp = self._t.delete_item(Key={"pk": f"OCODE#{code_hash}", "sk": "CODE"}, ReturnValues="ALL_OLD")
        it = resp.get("Attributes")
        return OAuthCode.model_validate_json(it["data"]) if it else None

    # Concesiones
    def put_grant(self, grant: OAuthGrant) -> None:
        self._t.put_item(
            Item={
                "pk": f"USER#{grant.user_id}",
                "sk": f"GRANT#{grant.id}",
                "type": "oauth_grant",
                "data": grant.model_dump_json(),
            }
        )

    def get_grant(self, user_id: str, grant_id: str) -> Optional[OAuthGrant]:
        it = self._t.get_item(
            Key={"pk": f"USER#{user_id}", "sk": f"GRANT#{grant_id}"}, ConsistentRead=True
        ).get("Item")
        return OAuthGrant.model_validate_json(it["data"]) if it else None

    def list_grants(self, user_id: str) -> list[OAuthGrant]:
        items = _query_all(
            self._t,
            KeyConditionExpression=Key("pk").eq(f"USER#{user_id}") & Key("sk").begins_with("GRANT#"),
        )
        grants = [OAuthGrant.model_validate_json(it["data"]) for it in items]
        return sorted(grants, key=lambda g: g.created_at, reverse=True)

    def delete_grant(self, grant: OAuthGrant) -> None:
        self._t.delete_item(Key={"pk": f"USER#{grant.user_id}", "sk": f"GRANT#{grant.id}"})

    def touch_grant(self, grant: OAuthGrant) -> None:
        try:
            self._t.put_item(
                Item={
                    "pk": f"USER#{grant.user_id}",
                    "sk": f"GRANT#{grant.id}",
                    "type": "oauth_grant",
                    "data": grant.model_dump_json(),
                },
                ConditionExpression=Attr("pk").exists(),  # no resucitar una revocada
            )
        except self._t.meta.client.exceptions.ConditionalCheckFailedException:
            pass

    # Refresh tokens
    def put_refresh(self, token: OAuthRefreshToken) -> None:
        self._t.put_item(
            Item={
                "pk": f"ORT#{token.token_hash}",
                "sk": "RT",
                "type": "oauth_refresh",
                "data": token.model_dump_json(exclude={"used_at"}),
                "ttl": _ttl(token.expires_at),
            }
        )

    def get_refresh(self, token_hash: str) -> Optional[OAuthRefreshToken]:
        it = self._t.get_item(Key={"pk": f"ORT#{token_hash}", "sk": "RT"}, ConsistentRead=True).get("Item")
        if not it:
            return None
        token = OAuthRefreshToken.model_validate_json(it["data"])
        token.used_at = _dt(it.get("used_at"))
        return token

    def mark_refresh_used(self, token_hash: str, used_at: datetime) -> bool:
        try:
            self._t.update_item(
                Key={"pk": f"ORT#{token_hash}", "sk": "RT"},
                UpdateExpression="SET used_at = :u",
                ConditionExpression=Attr("pk").exists() & Attr("used_at").not_exists(),
                ExpressionAttributeValues={":u": _iso(used_at)},
            )
            return True
        except self._t.meta.client.exceptions.ConditionalCheckFailedException:
            return False


class _DynamoAuditRepository:
    def __init__(self, table):
        self._t = table

    def record(self, event: AuditEvent) -> None:
        self._t.put_item(
            Item={
                "pk": "AUDIT",
                "sk": event.id,
                "type": "audit",
                "data": event.model_dump_json(),
                "ttl": _ttl(event.created_at) + _AUDIT_TTL_DAYS * 86400,
            }
        )

    def recent(self, limit: int = 100) -> list[AuditEvent]:
        resp = self._t.query(KeyConditionExpression=Key("pk").eq("AUDIT"), ScanIndexForward=False, Limit=limit)
        return [AuditEvent.model_validate_json(it["data"]) for it in resp.get("Items", [])]


# ── Contacto ─────────────────────────────────────────────────────
class _DynamoContactRepository:
    def __init__(self, table):
        self._t = table

    def create(self, message: ContactMessage) -> ContactMessage:
        self._t.put_item(
            Item={
                "pk": "CONTACT",
                "sk": f"MSG#{message.id}",
                "type": "contact",
                "id": message.id,
                "name": message.name,
                "email": message.email,
                "subject": message.subject,
                "body": message.body,
                "created_at": _iso(message.created_at),
            }
        )
        return message

    def list_recent(
        self, limit: int = 50, cursor: Optional[str] = None
    ) -> tuple[list[ContactMessage], Optional[str]]:
        kwargs: dict = {
            "KeyConditionExpression": Key("pk").eq("CONTACT") & Key("sk").begins_with("MSG#"),
            "ScanIndexForward": False,
            "Limit": limit,
        }
        if cursor:
            kwargs["ExclusiveStartKey"] = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
        resp = self._t.query(**kwargs)
        msgs = [
            ContactMessage(
                id=it["id"], name=it["name"], email=it["email"],
                subject=it.get("subject", ""), body=it.get("body", ""),
                created_at=_dt(it.get("created_at")),
            )
            for it in resp.get("Items", [])
        ]
        last = resp.get("LastEvaluatedKey")
        next_cursor = base64.urlsafe_b64encode(json.dumps(last).encode()).decode() if last else None
        return msgs, next_cursor


# ── Estadísticas ─────────────────────────────────────────────────
def _stats_bump(
    table,
    user_delta: int = 0,
    project_delta: int = 0,
    role_deltas: Optional[dict[str, int]] = None,
) -> None:
    """Actualiza contadores agregados con ADD atómico (best-effort)."""
    names: dict[str, str] = {}
    values: dict[str, int] = {}
    sets: list[str] = []
    if user_delta:
        names["#u"] = "user_count"
        values[":u"] = user_delta
        sets.append("#u :u")
    if project_delta:
        names["#p"] = "project_count"
        values[":p"] = project_delta
        sets.append("#p :p")
    for i, (role, delta) in enumerate((role_deltas or {}).items()):
        if not delta:
            continue
        names[f"#r{i}"] = f"users_{role}"
        values[f":r{i}"] = delta
        sets.append(f"#r{i} :r{i}")
    if not sets:
        return
    table.update_item(
        Key={"pk": "STATS", "sk": "GLOBAL"},
        UpdateExpression="ADD " + ", ".join(sets),
        ExpressionAttributeNames=names,
        ExpressionAttributeValues=values,
    )


class _DynamoStatsRepository:
    def __init__(self, table):
        self._t = table

    def bump(self, user_delta: int = 0, project_delta: int = 0, role_deltas: Optional[dict[str, int]] = None) -> None:
        _stats_bump(self._t, user_delta=user_delta, project_delta=project_delta, role_deltas=role_deltas)

    def get(self) -> GlobalStats:
        resp = self._t.get_item(Key={"pk": "STATS", "sk": "GLOBAL"})
        it = resp.get("Item") or {}
        return GlobalStats(
            user_count=_int(it.get("user_count", 0)),
            project_count=_int(it.get("project_count", 0)),
            users_admin=_int(it.get("users_admin", 0)),
            # Los contadores de los roles antiguos (free/invited) cuentan como standard.
            users_standard=_int(it.get("users_standard", 0))
            + _int(it.get("users_free", 0))
            + _int(it.get("users_invited", 0)),
            users_pro=_int(it.get("users_pro", 0)),
        )

    def recompute(self) -> GlobalStats:
        stats = GlobalStats()
        kwargs: dict = {"FilterExpression": Attr("type").is_in(["user", "project"])}
        while True:
            resp = self._t.scan(**kwargs)
            for it in resp.get("Items", []):
                if it.get("type") == "user":
                    stats.user_count += 1
                    role = normalize_role(it.get("role"))
                    setattr(stats, f"users_{role}", getattr(stats, f"users_{role}", 0) + 1)
                elif it.get("type") == "project":
                    stats.project_count += 1
            if "LastEvaluatedKey" not in resp:
                break
            kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
        self._t.put_item(
            Item={
                "pk": "STATS",
                "sk": "GLOBAL",
                "type": "stats",
                "user_count": stats.user_count,
                "project_count": stats.project_count,
                "users_admin": stats.users_admin,
                "users_standard": stats.users_standard,
                "users_pro": stats.users_pro,
            }
        )
        return stats


# ── Audio jobs (Audio Lab) ───────────────────────────────────────
#   job  pk=USER#{owner}  sk=AJOB#{id}   type=job
#   cola: gsi1pk="JOBQ" gsi1sk={id}  (sparse: solo mientras status=="queued")
def _job_item(j: AudioJob) -> dict:
    item = {
        "pk": f"USER#{j.owner_id}",
        "sk": f"AJOB#{j.id}",
        "type": "job",
        "id": j.id,
        "owner_id": j.owner_id,
        "kind": j.kind,
        "engine": j.engine,
        "status": j.status,
        "source_kind": j.source_kind,
        "source_ref": j.source_ref,
        "input_filename": j.input_filename,
        "params": json.dumps(j.params or {}),
        "outputs": json.dumps(j.outputs or []),
        "result": json.dumps(j.result or {}),
        "error": j.error,
        "logs": j.logs,
        "created_at": _iso(j.created_at),
        "updated_at": _iso(j.updated_at),
    }
    if j.status == "queued":
        item["gsi1pk"] = "JOBQ"
        item["gsi1sk"] = j.id
    return item


def _job_from_item(it: dict) -> AudioJob:
    return AudioJob(
        id=it["id"], owner_id=it["owner_id"], kind=it["kind"], engine=it["engine"],
        status=it.get("status", "queued"), source_kind=it.get("source_kind", "upload"),
        source_ref=it.get("source_ref", ""), input_filename=it.get("input_filename", ""),
        params=json.loads(it.get("params") or "{}"),
        outputs=json.loads(it.get("outputs") or "[]"),
        result=json.loads(it.get("result") or "{}"),
        error=it.get("error", ""), logs=it.get("logs", ""),
        created_at=_dt(it.get("created_at")), updated_at=_dt(it.get("updated_at")),
    )


class _DynamoJobRepository:
    def __init__(self, table):
        self._t = table

    def create(self, job: AudioJob) -> AudioJob:
        self._t.put_item(Item=_job_item(job))
        return job

    def get_owned(self, job_id: str, owner_id: str) -> Optional[AudioJob]:
        resp = self._t.get_item(Key={"pk": f"USER#{owner_id}", "sk": f"AJOB#{job_id}"})
        item = resp.get("Item")
        return _job_from_item(item) if item else None

    def list_for_owner(
        self, owner_id: str, limit: int = 50, cursor: Optional[str] = None
    ) -> tuple[list[AudioJob], Optional[str]]:
        kwargs: dict = {
            "KeyConditionExpression": Key("pk").eq(f"USER#{owner_id}") & Key("sk").begins_with("AJOB#"),
            "ScanIndexForward": False,
            "Limit": limit,
        }
        if cursor:
            kwargs["ExclusiveStartKey"] = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
        resp = self._t.query(**kwargs)
        jobs = [_job_from_item(it) for it in resp.get("Items", [])]
        last = resp.get("LastEvaluatedKey")
        next_cursor = base64.urlsafe_b64encode(json.dumps(last).encode()).decode() if last else None
        return jobs, next_cursor

    def update(self, job: AudioJob) -> AudioJob:
        # put_item sobrescribe el item completo: si status deja de ser "queued",
        # gsi1pk/gsi1sk desaparecen y el job sale de la cola (índice sparse).
        self._t.put_item(Item=_job_item(job))
        return job

    def delete(self, job: AudioJob) -> None:
        self._t.delete_item(Key={"pk": f"USER#{job.owner_id}", "sk": f"AJOB#{job.id}"})

    def claim_next(self) -> Optional[AudioJob]:
        resp = self._t.query(
            IndexName="GSI1",
            KeyConditionExpression=Key("gsi1pk").eq("JOBQ"),
            ScanIndexForward=True,
            Limit=1,
        )
        items = resp.get("Items", [])
        if not items:
            return None
        job = _job_from_item(items[0])
        try:
            self._t.update_item(
                Key={"pk": f"USER#{job.owner_id}", "sk": f"AJOB#{job.id}"},
                UpdateExpression="SET #s = :running REMOVE gsi1pk, gsi1sk",
                ConditionExpression=Attr("status").eq("queued"),
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":running": "running"},
            )
        except self._t.meta.client.exceptions.ConditionalCheckFailedException:
            return None  # otro worker lo tomó primero
        job.status = "running"
        return job


class DynamoRepositories:
    def __init__(self) -> None:
        table = _table()
        self.users = _DynamoUserRepository(table)
        self.folders = _DynamoFolderRepository(table)
        self.projects = _DynamoProjectRepository(table)
        self.versions = _DynamoVersionRepository(table)
        self.events = _DynamoEventRepository(table)
        self.reset_tokens = _DynamoResetTokenRepository(table)
        self.invitations = _DynamoInvitationRepository(table)
        self.api_tokens = _DynamoApiTokenRepository(table)
        self.mcp_log = _DynamoMcpLogRepository(table)
        self.oauth = _DynamoOAuthRepository(table)
        self.audit = _DynamoAuditRepository(table)
        self.contacts = _DynamoContactRepository(table)
        self.stats = _DynamoStatsRepository(table)
        self.jobs = _DynamoJobRepository(table)

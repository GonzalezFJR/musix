"""Modelos de dominio (Pydantic).

Antes eran tablas SQLModel; con la migración a DynamoDB single-table son modelos
Pydantic puros. Se mantienen los nombres de campo y `.model_dump()` para que los
routers y schemas no cambien de forma. Los IDs son ULID string (ver `app/ids.py`).
La (de)serialización item↔modelo de DynamoDB vive en `app/db/dynamo.py`.
"""

from datetime import datetime, timezone
from typing import Optional

from pydantic import BaseModel, Field, field_validator

from .ids import new_id


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# Roles de usuario.
#   admin    — acceso total: panel de admin + funciones experimentales de backend.
#   standard — cuenta normal (por defecto al aceptar una invitación): todo lo que
#              corre en el navegador + guardar proyectos y carpetas.
#   pro      — reservado para cuentas de pago. Hoy tiene los mismos permisos que
#              `standard`: las funciones de backend son experimentales y solo-admin.
# El "superadmin" no es un rol: es un admin cuyo email está en SUPERADMIN_EMAILS
# (o es el ADMIN_USERNAME sembrado). Ver `app/access.py`.
ROLES = ("admin", "standard", "pro")
DEFAULT_ROLE = "standard"
# Roles antiguos que aún pueden estar persistidos → rol actual.
LEGACY_ROLES = {"free": "standard", "invited": "standard"}


def normalize_role(role: object) -> str:
    """Mapea roles antiguos/desconocidos a uno válido (por defecto, `standard`)."""
    value = str(role or "").strip().lower()
    value = LEGACY_ROLES.get(value, value)
    return value if value in ROLES else DEFAULT_ROLE


# Modos de tema visual.
THEMES = ("light", "normal", "dark")
DEFAULT_THEME = "normal"


class User(BaseModel):
    id: str = Field(default_factory=new_id)
    email: str
    hashed_password: str = ""
    display_name: str = ""
    role: str = DEFAULT_ROLE

    # Perfil (opcional).
    author_name: str = ""
    first_name: str = ""
    last_name: str = ""
    location: str = ""

    # Preferencias.
    theme: str = DEFAULT_THEME
    preferences: dict = Field(default_factory=dict)

    # Enlace de cuenta con Google (OpenID `sub`), si se registró/entró por Google.
    google_sub: Optional[str] = None

    # Nº de proyectos (contador denormalizado, mantenido al crear/borrar proyectos).
    project_count: int = 0

    # Versión de las sesiones web: va dentro de cada JWT de sesión y se incrementa
    # para invalidarlas todas (cambio de contraseña, cambio de rol, "cerrar sesión en
    # todos los dispositivos").
    session_version: int = 0

    created_at: datetime = Field(default_factory=utcnow)

    @field_validator("role", mode="before")
    @classmethod
    def _normalize_role(cls, value: object) -> str:
        return normalize_role(value)


class Invitation(BaseModel):
    """Invitación pendiente para crear una cuenta (el registro público está cerrado).

    Una por email. El token viaja solo en el enlace enviado al invitado; aquí se
    guarda su hash. Caduca en `expires_at` (TTL nativo en DynamoDB).
    """

    email: str
    token_hash: str
    role: str = DEFAULT_ROLE
    invited_by: str = ""  # id del admin que invita
    created_at: datetime = Field(default_factory=utcnow)
    expires_at: datetime


# Permisos que puede llevar un token personal (y, en el futuro, uno de OAuth).
SCOPE_PROJECTS_READ = "projects:read"
SCOPE_PROJECTS_WRITE = "projects:write"
# Trabajos en el servidor (Audio Lab y render MP3): solo roles experimentales.
SCOPE_AUDIO_RUN = "audio:run"
TOKEN_SCOPES = (SCOPE_PROJECTS_READ, SCOPE_PROJECTS_WRITE, SCOPE_AUDIO_RUN)


class ApiToken(BaseModel):
    """Token personal para conectar clientes MCP (Claude Code, scripts…).

    El secreto se muestra una sola vez al crearlo; aquí solo vive su hash. No sirve
    como sesión web: únicamente lo acepta el servidor MCP (`/mcp`).
    """

    id: str = Field(default_factory=new_id)
    user_id: str
    name: str
    token_hash: str
    # Primeros caracteres del secreto, para reconocerlo en la lista.
    prefix: str = ""
    scopes: list[str] = Field(default_factory=lambda: [SCOPE_PROJECTS_READ])
    created_at: datetime = Field(default_factory=utcnow)
    expires_at: Optional[datetime] = None
    last_used_at: Optional[datetime] = None


class McpCall(BaseModel):
    """Registro de una llamada a una herramienta del servidor MCP (auditoría)."""

    id: str = Field(default_factory=new_id)
    user_id: str
    email: str = ""
    token_id: str = ""
    token_name: str = ""
    tool: str
    ok: bool = True
    error: str = ""
    duration_ms: int = 0
    # Tamaño de la respuesta en caracteres (≈ 4 por token): para vigilar el coste.
    chars: int = 0
    created_at: datetime = Field(default_factory=utcnow)


# ── OAuth 2.1 (clientes MCP como Claude.ai o ChatGPT) ───────────────
class OAuthClient(BaseModel):
    """Cliente registrado por registro dinámico (RFC 7591).

    Los clientes que se identifican con una URL (Client ID Metadata Document) no se
    guardan: su documento se descarga y se cachea al usarlos.
    """

    client_id: str
    client_name: str = ""
    client_uri: str = ""
    logo_uri: str = ""
    redirect_uris: list[str] = Field(default_factory=list)
    # "none" (cliente público, PKCE) | "client_secret_post" | "client_secret_basic"
    token_endpoint_auth_method: str = "none"
    secret_hash: str = ""
    created_at: datetime = Field(default_factory=utcnow)


class OAuthCode(BaseModel):
    """Código de autorización: de un solo uso y de vida muy corta. Se guarda su hash."""

    code_hash: str
    user_id: str
    client_id: str
    client_name: str = ""
    redirect_uri: str
    code_challenge: str
    scopes: list[str]
    resource: str
    expires_at: datetime


class OAuthGrant(BaseModel):
    """"Aplicación conectada": el permiso que un usuario dio a un cliente. Revocarla
    invalida al instante sus tokens de acceso y de refresco."""

    id: str = Field(default_factory=new_id)
    user_id: str
    client_id: str
    client_name: str = ""
    client_uri: str = ""
    scopes: list[str]
    created_at: datetime = Field(default_factory=utcnow)
    last_used_at: Optional[datetime] = None


class OAuthRefreshToken(BaseModel):
    """Refresh token opaco (se guarda su hash). Se rota en cada uso: presentar uno ya
    usado revoca la concesión entera (indicio de robo)."""

    token_hash: str
    grant_id: str
    user_id: str
    client_id: str
    expires_at: datetime
    used_at: Optional[datetime] = None


class AuditEvent(BaseModel):
    """Acción administrativa o de seguridad (quién hizo qué a quién)."""

    id: str = Field(default_factory=new_id)
    actor_id: str = ""
    actor_email: str = ""
    action: str
    target: str = ""
    detail: str = ""
    created_at: datetime = Field(default_factory=utcnow)


class Folder(BaseModel):
    """Directorio del dashboard. `parent_id` apunta a otra carpeta (subdirectorios)."""

    id: str = Field(default_factory=new_id)
    owner_id: str
    name: str
    parent_id: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)


class Project(BaseModel):
    """Proyecto *ligero*. Lo "gordo" (el score) vive como `.mu6` en el
    almacenamiento de ficheros (S3 + caché local), no aquí."""

    id: str = Field(default_factory=new_id)
    owner_id: str
    folder_id: Optional[str] = None
    title: str
    artist: str = ""
    description: str = ""
    has_score: bool = False
    original_filename: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    # Papelera: borrado lógico. Se purga (ficheros incluidos) pasados TRASH_DAYS.
    deleted_at: Optional[datetime] = None


class ScoreVersion(BaseModel):
    """Una versión guardada de la partitura de un proyecto (estado tras una escritura).

    El contenido vive comprimido en el almacenamiento (`versions/{id}.mu6.gz`); aquí
    solo los metadatos. La más reciente es el estado actual. Restaurar una versión
    crea otra nueva, así que también se puede deshacer.
    """

    id: str = Field(default_factory=new_id)
    project_id: str
    owner_id: str
    etag: str
    size: int = 0  # bytes del `.mu6` sin comprimir
    # Quién escribió: editor | mcp | api | restore | import | previous
    source: str
    label: str = ""  # p. ej. "write_bars pista 0, compases 0–15 · Claude"
    created_at: datetime = Field(default_factory=utcnow)


class LoginEvent(BaseModel):
    """Evento de inicio de sesión (para estadísticas de admin)."""

    id: str = Field(default_factory=new_id)
    user_id: str
    email: str = ""
    ip: Optional[str] = None
    user_agent: Optional[str] = None
    created_at: datetime = Field(default_factory=utcnow)


class PasswordResetToken(BaseModel):
    """Token de recuperación de contraseña. Caduca por TTL nativo de DynamoDB."""

    # sha256 del secreto que va en el enlace (el secreto no se guarda).
    token: str
    user_id: str
    email: str
    expires_at: datetime


class ContactMessage(BaseModel):
    """Mensaje del formulario público de contacto."""

    id: str = Field(default_factory=new_id)
    name: str
    email: str
    subject: str = ""
    body: str = ""
    created_at: datetime = Field(default_factory=utcnow)


class AudioJob(BaseModel):
    """Trabajo del Audio Lab: análisis / separación / transcripción de audio.

    Es asíncrono: se crea en estado `queued`, un worker lo toma (`running`) y al
    terminar queda en `done` o `error`. El audio de entrada y los artefactos de
    salida viven en el almacenamiento (no en la BD); aquí solo van referencias.
    """

    id: str = Field(default_factory=new_id)
    owner_id: str
    # analysis | separation | transcription
    kind: str
    # id del engine seleccionado (p. ej. "probe", "librosa", "demucs", "basic-pitch").
    engine: str
    # queued | running | done | error
    status: str = "queued"
    # upload | youtube
    source_kind: str = "upload"
    # clave de storage del input (upload) o URL (youtube, hasta que se descarga).
    source_ref: str = ""
    input_filename: str = ""
    params: dict = Field(default_factory=dict)
    # Artefactos: [{name, key, kind, meta}]. `key` es la clave en storage.
    outputs: list[dict] = Field(default_factory=list)
    # Resumen estructurado del resultado (p. ej. tempo/tonalidad para análisis).
    result: dict = Field(default_factory=dict)
    error: str = ""
    logs: str = ""
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class GlobalStats(BaseModel):
    """Contadores agregados para el panel de admin."""

    user_count: int = 0
    project_count: int = 0
    users_admin: int = 0
    users_standard: int = 0
    users_pro: int = 0

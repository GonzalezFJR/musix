from datetime import datetime
from typing import Optional

from pydantic import BaseModel, EmailStr, Field

# Longitud de contraseña al CREARLA (registro, invitación, reseteo). El login no
# la valida: las contraseñas antiguas más cortas siguen funcionando.
PASSWORD_MIN = 8
PASSWORD_MAX = 256


# ── Usuarios ─────────────────────────────────────────────────────
class UserCreate(BaseModel):
    email: EmailStr
    password: str = Field(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX)
    display_name: str = ""
    # Perfil opcional al registrarse.
    author_name: str = ""
    first_name: str = ""
    last_name: str = ""
    location: str = ""
    # Token de Cloudflare Turnstile.
    captcha_token: str = ""


class UserRead(BaseModel):
    id: str
    # Identificador de login: normalmente un email, pero el admin sembrado puede
    # usar un nombre de usuario simple, así que no forzamos formato email aquí.
    email: str
    role: str
    display_name: str
    author_name: str = ""
    first_name: str = ""
    last_name: str = ""
    location: str = ""
    theme: str = "normal"
    preferences: dict = {}
    # Derivados de la política de acceso (app/access.py), no editables.
    is_superadmin: bool = False
    # Puede usar las funciones experimentales de backend (render, Audio Lab…).
    experimental: bool = False
    # Puede conectar clientes MCP (y crear tokens personales para ello).
    mcp: bool = False


class UserProfileUpdate(BaseModel):
    """Actualización de perfil y preferencias del usuario (PATCH /auth/me)."""

    display_name: Optional[str] = None
    author_name: Optional[str] = None
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    location: Optional[str] = None
    theme: Optional[str] = None
    preferences: Optional[dict] = None


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


# ── Recuperación de contraseña ───────────────────────────────────
class ForgotPasswordRequest(BaseModel):
    email: EmailStr
    captcha_token: str = ""


class ResetPasswordRequest(BaseModel):
    token: str
    password: str = Field(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX)
    captcha_token: str = ""


# ── Invitaciones (el registro público está cerrado) ──────────────
class InvitationInfo(BaseModel):
    """Lo que ve el invitado al abrir su enlace."""

    email: str
    role: str
    expires_at: datetime


class InvitationAccept(BaseModel):
    email: EmailStr
    token: str
    password: str = Field(min_length=PASSWORD_MIN, max_length=PASSWORD_MAX)
    display_name: str = ""


class AdminInvitationCreate(BaseModel):
    email: EmailStr
    role: str = "standard"


class AdminInvitationRead(BaseModel):
    email: str
    role: str
    invited_by: str = ""
    created_at: datetime
    expires_at: datetime
    expired: bool = False


class AdminInvitationCreated(AdminInvitationRead):
    # El enlace solo se devuelve al crearla (en BD se guarda el hash del token).
    invite_url: str
    email_sent: bool


# ── Contacto ─────────────────────────────────────────────────────
class ContactRequest(BaseModel):
    name: str
    email: EmailStr
    subject: str = ""
    message: str
    captcha_token: str = ""


# ── Config pública (claves no secretas para el frontend) ─────────
class PublicConfig(BaseModel):
    turnstile_site_key: str
    google_enabled: bool
    registration_enabled: bool
    # Modo local sin login: el frontend entra directo como admin y oculta
    # las pantallas de autenticación.
    auth_disabled: bool = False


# ── Score API (edición programática de partituras, orientada a LLM) ─
class ScoreOpsRequest(BaseModel):
    """Lote de operaciones de edición sobre la partitura de un proyecto.

    Cada op es un objeto `{ "op": "<nombre>", ... }`. Ver `GET /api/score/ops`
    para la lista de operaciones y `docs/SCORE-API.md` para los argumentos.
    Es atómico: si una op falla, no se persiste nada.
    """

    ops: list[dict] = []
    # ETag esperado de la partitura actual (bloqueo optimista). Si se envía y no
    # coincide con el estado en servidor → 409 Conflict.
    expected_etag: Optional[str] = None
    # Metadatos iniciales si el proyecto aún no tiene partitura (se crea una nueva).
    meta: Optional[dict] = None


class ScoreNewRequest(BaseModel):
    meta: Optional[dict] = None
    # Si el proyecto ya tiene partitura, sobrescribir requiere force=True.
    force: bool = False


class ScoreReadResponse(BaseModel):
    has_score: bool
    etag: Optional[str] = None
    ir: Optional[dict] = None


class ScoreOpsResponse(BaseModel):
    etag: str
    ir: dict
    results: list[dict] = []


# ── Audio Lab (análisis / separación / transcripción) ───────────
class AudioOutput(BaseModel):
    name: str
    kind: str
    meta: dict = {}


class AudioJobRead(BaseModel):
    id: str
    kind: str
    engine: str
    status: str
    source_kind: str
    input_filename: str = ""
    params: dict = {}
    outputs: list[AudioOutput] = []
    result: dict = {}
    error: str = ""
    created_at: datetime
    updated_at: datetime


class AudioJobList(BaseModel):
    jobs: list[AudioJobRead]
    next_cursor: Optional[str] = None


class AudioEngineInfo(BaseModel):
    id: str
    kind: str
    label: str
    needs_gpu: bool
    available: bool
    params_schema: dict = {}


# ── Carpetas ─────────────────────────────────────────────────────
class FolderCreate(BaseModel):
    name: str
    parent_id: Optional[str] = None


class FolderUpdate(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[str] = None


class FolderRead(BaseModel):
    id: str
    name: str
    parent_id: Optional[str]
    created_at: datetime


# ── Proyectos ────────────────────────────────────────────────────
class ProjectCreate(BaseModel):
    title: str
    artist: str = ""
    description: str = ""
    folder_id: Optional[str] = None


class ProjectUpdate(BaseModel):
    title: Optional[str] = None
    artist: Optional[str] = None
    description: Optional[str] = None
    folder_id: Optional[str] = None
    # Sentinela para distinguir "no tocar folder" de "mover a raíz (null)".
    move_to_root: bool = False
    score: Optional[dict] = None
    # ETag de la partitura que el cliente cargó (bloqueo optimista). Si se envía
    # junto a `score` y no coincide con lo guardado → 409 Conflict.
    expected_etag: Optional[str] = None


class ProjectSummary(BaseModel):
    id: str
    title: str
    artist: str
    description: str = ""
    folder_id: Optional[str]
    has_score: bool = False
    original_filename: Optional[str]
    created_at: datetime
    updated_at: datetime


class TrashedProject(ProjectSummary):
    deleted_at: datetime
    purge_at: datetime  # cuándo se borrará del todo


class ScoreState(BaseModel):
    """Estado ligero de la partitura: el editor lo consulta al recuperar el foco
    para saber si alguien (otra pestaña, un asistente vía MCP…) la cambió."""

    etag: Optional[str] = None
    updated_at: datetime
    # Origen de la última versión del historial (editor, mcp, api, restore…).
    last_source: Optional[str] = None
    last_label: str = ""


class VersionRead(BaseModel):
    id: str
    etag: str
    size: int
    source: str
    label: str
    created_at: datetime
    current: bool = False


class VersionRestore(BaseModel):
    # ETag que el cliente tiene ahora (si cambió entretanto → 409).
    expected_etag: Optional[str] = None


class ProjectRead(ProjectSummary):
    score: dict
    # ETag de contenido de la partitura (None si el proyecto aún no tiene).
    etag: Optional[str] = None


class ProjectSaved(ProjectSummary):
    """Respuesta de PATCH: metadatos + ETag nuevo, SIN devolver la partitura
    (el cliente ya la tiene; reenviarla duplicaba el tráfico de cada guardado)."""

    etag: Optional[str] = None


# ── Admin ────────────────────────────────────────────────────────
class AdminUserSummary(BaseModel):
    id: str
    email: str
    display_name: str
    role: str
    is_superadmin: bool = False
    project_count: int = 0
    last_login: Optional[datetime] = None
    created_at: datetime


class AdminUserList(BaseModel):
    users: list[AdminUserSummary]
    # Cursor opaco para la siguiente página (None si no hay más).
    next_cursor: Optional[str] = None


class AdminUserDetail(AdminUserSummary):
    author_name: str = ""
    first_name: str = ""
    last_name: str = ""
    location: str = ""
    projects: list[ProjectSummary] = []


class AdminUserUpdate(BaseModel):
    role: Optional[str] = None
    display_name: Optional[str] = None


class LoginEventRead(BaseModel):
    user_id: str
    email: str = ""
    created_at: datetime


class AdminStats(BaseModel):
    user_count: int
    project_count: int
    users_admin: int
    users_standard: int
    users_pro: int
    recent_logins: list[LoginEventRead] = []


class ContactMessageRead(BaseModel):
    id: str
    name: str
    email: EmailStr
    subject: str = ""
    body: str = ""
    created_at: datetime


class AdminContactList(BaseModel):
    messages: list[ContactMessageRead]
    next_cursor: Optional[str] = None


# ── Tokens personales / MCP ──────────────────────────────────────
class ApiTokenCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    # Días de validez; None = no caduca (se puede revocar en cualquier momento).
    expires_in_days: Optional[int] = Field(default=90, ge=1, le=366)
    # Permitir también escribir (crear, editar, mover, borrar). Lectura siempre.
    write: bool = True
    # Permitir lanzar trabajos de audio y render (solo si el rol tiene acceso).
    audio: bool = False


class ApiTokenRead(BaseModel):
    id: str
    name: str
    prefix: str
    scopes: list[str]
    created_at: datetime
    expires_at: Optional[datetime] = None
    last_used_at: Optional[datetime] = None


class ApiTokenCreated(ApiTokenRead):
    # El secreto completo: solo se devuelve aquí, una vez.
    token: str
    # URL del servidor MCP a la que conectar el cliente.
    mcp_url: str


class AdminMcpCall(BaseModel):
    id: str
    user_id: str
    email: str
    token_name: str
    tool: str
    ok: bool
    error: str
    duration_ms: int
    chars: int
    created_at: datetime


class AdminAuditEvent(BaseModel):
    id: str
    actor_id: str
    actor_email: str
    action: str
    target: str
    detail: str
    created_at: datetime


class GrantRead(BaseModel):
    """Aplicación conectada por OAuth (lo que ve el usuario en Ajustes)."""

    id: str
    client_id: str
    client_name: str
    client_uri: str
    scopes: list[str]
    created_at: datetime
    last_used_at: Optional[datetime] = None


class AdminConnections(BaseModel):
    """Tokens personales y aplicaciones conectadas (OAuth) de un usuario."""

    tokens: list[ApiTokenRead]
    grants: list[GrantRead]

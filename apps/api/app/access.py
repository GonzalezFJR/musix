"""Política de acceso: quién es superadmin y quién puede usar lo experimental.

Centralizado aquí para que routers, deps y esquemas usen la misma regla.

  • Superadmin: admin cuyo email está en SUPERADMIN_EMAILS (o es ADMIN_USERNAME).
    No se puede degradar ni borrar y es el único que nombra/quita admins.
  • Funciones experimentales (todo lo que ejecuta trabajo en el backend: render
    MP3, Audio Lab, Score API, conversión MIDI): solo roles de EXPERIMENTAL_ROLES
    (por defecto, `admin`). El resto de usuarios usa lo que corre en el navegador.
  • Servidor MCP: roles de MCP_ROLES (por defecto, `admin`). Se comprueba en cada
    llamada con el rol actual, así que degradar a alguien corta su acceso aunque
    su token siga vivo.
"""

from __future__ import annotations

from .config import get_settings
from .models import SCOPE_AUDIO_RUN, TOKEN_SCOPES, User


def is_superadmin_email(email: str) -> bool:
    return email.strip().lower() in get_settings().superadmins


def is_superadmin(user: User) -> bool:
    return user.role == "admin" and is_superadmin_email(user.email)


def has_experimental_access(user: User) -> bool:
    return user.role in get_settings().experimental_role_set


def has_mcp_access(user: User) -> bool:
    settings = get_settings()
    return settings.mcp_enabled and user.role in settings.mcp_role_set


def allowed_scopes(user: User) -> list[str]:
    """Permisos MCP que este usuario puede conceder: los de audio solo si su rol
    tiene acceso a lo experimental. Se aplica al autorizar y en cada llamada."""
    return [s for s in TOKEN_SCOPES if s != SCOPE_AUDIO_RUN or has_experimental_access(user)]

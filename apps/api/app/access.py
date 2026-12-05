"""Política de acceso: quién es superadmin y quién puede usar lo experimental.

Centralizado aquí para que routers, deps y esquemas usen la misma regla.

  • Superadmin: admin cuyo email está en SUPERADMIN_EMAILS (o es ADMIN_USERNAME).
    No se puede degradar ni borrar y es el único que nombra/quita admins.
  • Funciones experimentales (todo lo que ejecuta trabajo en el backend: render
    MP3, Audio Lab, Score API, conversión MIDI): solo roles de EXPERIMENTAL_ROLES
    (por defecto, `admin`). El resto de usuarios usa lo que corre en el navegador.
"""

from __future__ import annotations

from .config import get_settings
from .models import User


def is_superadmin_email(email: str) -> bool:
    return email.strip().lower() in get_settings().superadmins


def is_superadmin(user: User) -> bool:
    return user.role == "admin" and is_superadmin_email(user.email)


def has_experimental_access(user: User) -> bool:
    return user.role in get_settings().experimental_role_set

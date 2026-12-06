from typing import Annotated, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer

from .access import has_experimental_access, has_mcp_access, is_superadmin
from .config import get_settings
from .db import Repositories, get_repositories
from .models import User
from .security import decode_token

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login", auto_error=False)

# Email del admin local cuando AUTH_DISABLED está activo y no se configuró
# ADMIN_USERNAME explícitamente.
_DEV_ADMIN_EMAIL = "admin@local"


def get_repos() -> Repositories:
    return get_repositories()


def _dev_admin(repos: Repositories) -> User:
    """Devuelve (creándolo si hace falta) el usuario admin local.

    Solo se usa en modo AUTH_DISABLED (desarrollo). Garantiza que exista una
    cuenta admin a la que asociar todas las peticiones sin login.
    """
    from .security import hash_password

    settings = get_settings()
    email = settings.admin_username or _DEV_ADMIN_EMAIL
    user = repos.users.get_by_email(email)
    if user is None:
        user = User(
            email=email,
            hashed_password=hash_password(settings.admin_password or "admin"),
            display_name="Admin (local)",
            role="admin",
        )
        try:
            repos.users.create(user)
        except ValueError:
            user = repos.users.get_by_email(email)
    return user


def get_current_user(
    token: Annotated[Optional[str], Depends(oauth2_scheme)],
    repos: Annotated[Repositories, Depends(get_repos)],
) -> User:
    # Modo local sin autenticación: toda petición entra como admin.
    if get_settings().auth_disabled:
        return _dev_admin(repos)
    credentials_exc = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Credenciales no válidas",
        headers={"WWW-Authenticate": "Bearer"},
    )
    if not token:
        raise credentials_exc
    payload = decode_token(token)
    if payload is None:
        raise credentials_exc
    # `sub` es el id del usuario (ULID).
    user = repos.users.get_by_id(payload["sub"])
    # Sesión revocada: se cambió la contraseña o el rol, o se cerraron todas.
    if user is None or int(payload.get("ver", 0)) != user.session_version:
        raise credentials_exc
    return user


def require_admin(user: Annotated[User, Depends(get_current_user)]) -> User:
    if user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Se requiere rol de administrador")
    return user


def require_superadmin(user: Annotated[User, Depends(get_current_user)]) -> User:
    if not is_superadmin(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Se requiere ser superadministrador")
    return user


def require_experimental(user: Annotated[User, Depends(get_current_user)]) -> User:
    """Funciones EXPERIMENTALES: todo lo que ejecuta trabajo en el backend (render
    MP3, Audio Lab, Score API, conversión MIDI). De momento, solo administradores;
    el resto de cuentas usa únicamente lo que corre en el navegador."""
    if not has_experimental_access(user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Función experimental: de momento solo está disponible para administradores.",
        )
    return user


def require_mcp(user: Annotated[User, Depends(get_current_user)]) -> User:
    """Quien puede conectar clientes MCP (y, por tanto, gestionar tokens personales)."""
    if not has_mcp_access(user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "El acceso por MCP es experimental: de momento solo está disponible para administradores.",
        )
    return user


def client_ip(request: Request) -> Optional[str]:
    """IP del cliente. Detrás del edge se toma de la cabecera de confianza
    configurada (CLIENT_IP_HEADER, p. ej. X-Real-IP fijada por nginx)."""
    header = get_settings().client_ip_header
    if header:
        value = request.headers.get(header, "").split(",")[0].strip()
        if value:
            return value
    return request.client.host if request.client else None


CurrentUser = Annotated[User, Depends(get_current_user)]
AdminUser = Annotated[User, Depends(require_admin)]
SuperAdminUser = Annotated[User, Depends(require_superadmin)]
ExperimentalUser = Annotated[User, Depends(require_experimental)]
McpUser = Annotated[User, Depends(require_mcp)]
Repos = Annotated[Repositories, Depends(get_repos)]

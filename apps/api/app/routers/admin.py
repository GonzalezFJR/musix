from datetime import timedelta
from typing import Optional
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query, status

from ..access import is_superadmin, is_superadmin_email
from ..config import get_settings
from ..deps import AdminUser, Repos
from ..models import ROLES, Invitation, User, utcnow
from ..schemas import (
    AdminContactList,
    AdminMcpCall,
    AdminInvitationCreate,
    AdminInvitationCreated,
    AdminInvitationRead,
    AdminStats,
    AdminUserDetail,
    AdminUserList,
    AdminUserSummary,
    AdminUserUpdate,
    ContactMessageRead,
    LoginEventRead,
    ProjectSummary,
)
from ..security import hash_token, new_reset_token
from ..services.email import send_mail
from ..storage import get_storage

router = APIRouter(prefix="/api/admin", tags=["admin"])
settings = get_settings()


def _require_superadmin_for_admin_role(actor: User) -> None:
    """Nombrar, degradar, invitar o borrar administradores es cosa del superadmin."""
    if not is_superadmin(actor):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Solo el superadministrador puede gestionar administradores"
        )


@router.get("/stats", response_model=AdminStats)
def admin_stats(admin: AdminUser, repos: Repos) -> AdminStats:
    stats = repos.stats.get()
    logins = [
        LoginEventRead(user_id=e.user_id, email=e.email, created_at=e.created_at)
        for e in repos.events.recent_logins(limit=25)
    ]
    return AdminStats(**stats.model_dump(), recent_logins=logins)


@router.get("/users", response_model=AdminUserList)
def admin_list_users(
    admin: AdminUser,
    repos: Repos,
    cursor: Optional[str] = None,
    limit: int = Query(50, ge=1, le=100),
) -> AdminUserList:
    users, next_cursor = repos.users.list_all(limit=limit, cursor=cursor)
    summaries = []
    for u in users:
        last = repos.events.last_login_for(u.id)
        summaries.append(
            AdminUserSummary(
                id=u.id,
                email=u.email,
                display_name=u.display_name,
                role=u.role,
                is_superadmin=is_superadmin(u),
                project_count=u.project_count,
                last_login=last.created_at if last else None,
                created_at=u.created_at,
            )
        )
    return AdminUserList(users=summaries, next_cursor=next_cursor)


@router.get("/users/{user_id}", response_model=AdminUserDetail)
def admin_get_user(user_id: str, admin: AdminUser, repos: Repos) -> AdminUserDetail:
    user = repos.users.get_by_id(user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Usuario no encontrado")
    projects = [ProjectSummary(**p.model_dump()) for p in repos.projects.list_for_owner(user.id)]
    last = repos.events.last_login_for(user.id)
    return AdminUserDetail(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        role=user.role,
        is_superadmin=is_superadmin(user),
        project_count=user.project_count,
        last_login=last.created_at if last else None,
        created_at=user.created_at,
        author_name=user.author_name,
        first_name=user.first_name,
        last_name=user.last_name,
        location=user.location,
        projects=projects,
    )


@router.patch("/users/{user_id}", response_model=AdminUserDetail)
def admin_update_user(
    user_id: str, data: AdminUserUpdate, admin: AdminUser, repos: Repos
) -> AdminUserDetail:
    user = repos.users.get_by_id(user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Usuario no encontrado")
    old_role = user.role
    if data.role is not None and data.role != old_role:
        if data.role not in ROLES:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Rol no válido")
        if is_superadmin(user):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "El rol del superadministrador no se puede cambiar"
            )
        if "admin" in (data.role, old_role):
            _require_superadmin_for_admin_role(admin)
        user.role = data.role
    if data.display_name is not None:
        user.display_name = data.display_name
    repos.users.update(user)
    if data.role is not None and data.role != old_role:
        repos.stats.bump(role_deltas={old_role: -1, data.role: 1})
    return admin_get_user(user_id, admin, repos)


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def admin_delete_user(user_id: str, admin: AdminUser, repos: Repos) -> None:
    user = repos.users.get_by_id(user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Usuario no encontrado")
    if user.id == admin.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No puedes borrarte a ti mismo")
    if is_superadmin(user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "El superadministrador no se puede borrar")
    if user.role == "admin":
        _require_superadmin_for_admin_role(admin)
    repos.users.delete(user)
    get_storage().delete_prefix(f"users/{user.id}")


# ── Invitaciones (única vía de alta mientras el registro esté cerrado) ──
def _invitation_read(inv: Invitation) -> AdminInvitationRead:
    return AdminInvitationRead(
        email=inv.email,
        role=inv.role,
        invited_by=inv.invited_by,
        created_at=inv.created_at,
        expires_at=inv.expires_at,
        expired=inv.expires_at < utcnow(),
    )


@router.get("/invitations", response_model=list[AdminInvitationRead])
def admin_list_invitations(admin: AdminUser, repos: Repos) -> list[AdminInvitationRead]:
    return [_invitation_read(i) for i in repos.invitations.list_all()]


@router.post(
    "/invitations", response_model=AdminInvitationCreated, status_code=status.HTTP_201_CREATED
)
def admin_create_invitation(
    data: AdminInvitationCreate, admin: AdminUser, repos: Repos
) -> AdminInvitationCreated:
    """Invita a un email. Si ya tenía una invitación pendiente, se reemplaza (el
    enlace anterior deja de valer). Devuelve el enlace por si el correo no llega."""
    if data.role not in ROLES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Rol no válido")
    if data.role == "admin" or is_superadmin_email(data.email):
        _require_superadmin_for_admin_role(admin)
    if repos.users.get_by_email(data.email) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ya existe una cuenta con ese email")

    token = new_reset_token()
    invitation = repos.invitations.put(
        Invitation(
            email=str(data.email),
            token_hash=hash_token(token),
            role=data.role,
            invited_by=admin.id,
            expires_at=utcnow() + timedelta(days=settings.invitation_ttl_days),
        )
    )
    query = urlencode({"email": invitation.email, "token": token})
    invite_url = f"{settings.public_base_url.rstrip('/')}/invite?{query}"
    sent = send_mail(
        invitation.email,
        "Te han invitado a Musix",
        f"<p>Tienes una invitación para crear tu cuenta en Musix, el editor de "
        f"partituras y tablatura en el navegador.</p>"
        f'<p><a href="{invite_url}">Crear mi cuenta</a> '
        f"(el enlace caduca en {settings.invitation_ttl_days} días).</p>"
        f"<p>Si no esperabas este mensaje, puedes ignorarlo.</p>",
    )
    return AdminInvitationCreated(
        **_invitation_read(invitation).model_dump(), invite_url=invite_url, email_sent=sent
    )


@router.delete("/invitations/{email}", status_code=status.HTTP_204_NO_CONTENT)
def admin_delete_invitation(email: str, admin: AdminUser, repos: Repos) -> None:
    repos.invitations.delete(email)


@router.get("/contacts", response_model=AdminContactList)
def admin_list_contacts(
    admin: AdminUser,
    repos: Repos,
    cursor: Optional[str] = None,
    limit: int = Query(50, ge=1, le=100),
) -> AdminContactList:
    messages, next_cursor = repos.contacts.list_recent(limit=limit, cursor=cursor)
    return AdminContactList(
        messages=[ContactMessageRead(**m.model_dump()) for m in messages],
        next_cursor=next_cursor,
    )


@router.get("/mcp-calls", response_model=list[AdminMcpCall])
def admin_list_mcp_calls(
    admin: AdminUser, repos: Repos, limit: int = Query(100, ge=1, le=500)
) -> list[AdminMcpCall]:
    """Últimas llamadas a herramientas del servidor MCP (quién, qué, cuánto tardó)."""
    return [AdminMcpCall(**c.model_dump(exclude={"token_id"})) for c in repos.mcp_log.recent(limit)]


@router.post("/recompute-stats", response_model=AdminStats)
def admin_recompute_stats(admin: AdminUser, repos: Repos) -> AdminStats:
    stats = repos.stats.recompute()
    return AdminStats(**stats.model_dump(), recent_logins=[])

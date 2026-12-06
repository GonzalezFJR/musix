import json
import logging
import urllib.parse
import urllib.request
from datetime import timedelta
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm

from ..access import has_experimental_access, has_mcp_access, is_superadmin, is_superadmin_email
from ..config import get_settings
from ..deps import CurrentUser, Repos, client_ip
from ..models import DEFAULT_ROLE, THEMES, Invitation, LoginEvent, PasswordResetToken, User, utcnow
from ..schemas import (
    ForgotPasswordRequest,
    InvitationAccept,
    InvitationInfo,
    ResetPasswordRequest,
    Token,
    UserCreate,
    UserProfileUpdate,
    UserRead,
)
from ..security import (
    session_token,
    hash_password,
    hash_token,
    new_reset_token,
    sign_state,
    tokens_match,
    verify_password,
    verify_state,
)
from ..services.captcha import verify_turnstile
from ..services.email import send_mail
from ..services.ratelimit import FailureLimiter, RateLimiter

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth", tags=["auth"])
settings = get_settings()

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"

# Fallos de login por IP y por email (ventana deslizante en memoria).
login_limiter = FailureLimiter(settings.login_max_failures, settings.login_failure_window_seconds)
# Correos de recuperación: el captcha frena bots, esto frena el bombardeo a un buzón
# (por email) y el abuso desde una IP.
forgot_limiter_email = RateLimiter(3, 3600)
forgot_limiter_ip = RateLimiter(10, 3600)

GOOGLE_NONCE_COOKIE = "mu6_google_nonce"


def _google_redirect_uri() -> str:
    return f"{settings.public_base_url.rstrip('/')}/api/auth/google/callback"


def user_read(user: User) -> UserRead:
    return UserRead(
        **user.model_dump(),
        is_superadmin=is_superadmin(user),
        experimental=has_experimental_access(user),
        mcp=has_mcp_access(user),
    )


def valid_invitation(repos, email: str) -> Optional[Invitation]:
    """Invitación pendiente y no caducada para ese email (o None)."""
    invitation = repos.invitations.get(email)
    if invitation is None or invitation.expires_at < utcnow():
        return None
    return invitation


@router.post("/register", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def register(data: UserCreate, request: Request, repos: Repos) -> UserRead:
    # Registro público cerrado por defecto: las cuentas nacen de una invitación
    # (POST /auth/invitation/accept) o del login con Google de un invitado.
    if not settings.allow_registration:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "El registro está cerrado: el acceso es por invitación"
        )
    if not verify_turnstile(data.captcha_token, client_ip(request)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Captcha no válido")
    # Este alta no verifica el email, así que nunca puede reclamar uno de superadmin.
    if is_superadmin_email(data.email):
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese email ya está registrado")
    user = User(
        email=data.email,
        hashed_password=hash_password(data.password),
        role=DEFAULT_ROLE,
        display_name=data.display_name or data.email.split("@")[0],
        author_name=data.author_name,
        first_name=data.first_name,
        last_name=data.last_name,
        location=data.location,
    )
    try:
        repos.users.create(user)
    except ValueError:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ese email ya está registrado")
    return user_read(user)


@router.post("/login", response_model=Token)
def login(
    form: Annotated[OAuth2PasswordRequestForm, Depends()],
    request: Request,
    repos: Repos,
) -> Token:
    # OAuth2PasswordRequestForm usa "username"; aquí es el email.
    ip = client_ip(request)
    keys = [f"email:{form.username.strip().lower()}"] + ([f"ip:{ip}"] if ip else [])
    if login_limiter.blocked(*keys):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.",
        )
    user = repos.users.get_by_email(form.username)
    if not user or not verify_password(form.password, user.hashed_password):
        login_limiter.fail(*keys)
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            "Email o contraseña incorrectos",
            headers={"WWW-Authenticate": "Bearer"},
        )
    login_limiter.reset(*keys)
    repos.events.record_login(LoginEvent(user_id=user.id, email=user.email, ip=ip))
    return Token(access_token=session_token(user))


@router.get("/me", response_model=UserRead)
def me(user: CurrentUser) -> UserRead:
    return user_read(user)


@router.patch("/me", response_model=UserRead)
def update_me(data: UserProfileUpdate, user: CurrentUser, repos: Repos) -> UserRead:
    fields = data.model_dump(exclude_unset=True)
    if "theme" in fields and fields["theme"] not in THEMES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Tema no válido")
    for key, value in fields.items():
        if value is not None:
            setattr(user, key, value)
    return user_read(repos.users.update(user))


# ── Invitaciones ─────────────────────────────────────────────────
def _checked_invitation(repos, email: str, token: str) -> Invitation:
    invitation = valid_invitation(repos, email)
    if invitation is None or not tokens_match(token, invitation.token_hash):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invitación no válida o caducada")
    return invitation


@router.get("/invitation", response_model=InvitationInfo)
def get_invitation(email: str, token: str, repos: Repos) -> InvitationInfo:
    """Valida el enlace de invitación (para pintar la pantalla de alta)."""
    invitation = _checked_invitation(repos, email, token)
    return InvitationInfo(
        email=invitation.email, role=invitation.role, expires_at=invitation.expires_at
    )


@router.post("/invitation/accept", response_model=Token, status_code=status.HTTP_201_CREATED)
def accept_invitation(data: InvitationAccept, request: Request, repos: Repos) -> Token:
    """Crea la cuenta del invitado (con contraseña) y abre sesión."""
    invitation = _checked_invitation(repos, data.email, data.token)
    user = User(
        email=invitation.email,
        hashed_password=hash_password(data.password),
        # El enlace llegó a ese buzón, así que el email está verificado.
        role="admin" if is_superadmin_email(invitation.email) else invitation.role,
        display_name=data.display_name.strip() or invitation.email.split("@")[0],
    )
    try:
        repos.users.create(user)
    except ValueError:
        raise HTTPException(status.HTTP_409_CONFLICT, "Ya existe una cuenta con ese email")
    repos.invitations.delete(invitation.email)
    repos.events.record_login(
        LoginEvent(user_id=user.id, email=user.email, ip=client_ip(request))
    )
    return Token(access_token=session_token(user))


# ── Recuperación de contraseña ───────────────────────────────────
@router.post("/forgot-password", status_code=status.HTTP_200_OK)
def forgot_password(data: ForgotPasswordRequest, request: Request, repos: Repos) -> dict:
    ip = client_ip(request)
    if not verify_turnstile(data.captcha_token, ip):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Captcha no válido")
    if (ip and not forgot_limiter_ip.allow(ip)) or not forgot_limiter_email.allow(data.email.strip().lower()):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Demasiadas solicitudes. Espera un rato antes de pedir otro enlace.",
        )
    user = repos.users.get_by_email(data.email)
    # Respuesta uniforme: no revelar si el email existe.
    if user:
        token = new_reset_token()
        repos.reset_tokens.create(
            PasswordResetToken(
                # Solo el hash: quien lea la BD no puede usar los enlaces vivos.
                token=hash_token(token),
                user_id=user.id,
                email=user.email,
                expires_at=utcnow() + timedelta(hours=1),
            )
        )
        link = f"{settings.public_base_url.rstrip('/')}/reset-password?token={token}"
        send_mail(
            user.email,
            "Recupera tu contraseña — Musix",
            f"<p>Has solicitado recuperar tu contraseña.</p>"
            f'<p><a href="{link}">Pulsa aquí para establecer una nueva</a> (caduca en 1 hora).</p>'
            f"<p>Si no fuiste tú, ignora este mensaje.</p>",
        )
    return {"ok": True}


@router.post("/reset-password", status_code=status.HTTP_200_OK)
def reset_password(data: ResetPasswordRequest, request: Request, repos: Repos) -> dict:
    if not verify_turnstile(data.captcha_token, client_ip(request)):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Captcha no válido")
    entry = repos.reset_tokens.get(hash_token(data.token))
    if entry is None or entry.expires_at < utcnow():
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enlace inválido o caducado")
    user = repos.users.get_by_id(entry.user_id)
    if user is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Enlace inválido")
    user.hashed_password = hash_password(data.password)
    # Nueva contraseña: las sesiones abiertas con la anterior dejan de valer.
    user.session_version += 1
    repos.users.update(user)
    repos.reset_tokens.delete(entry.token)
    return {"ok": True}


@router.post("/logout-all", response_model=Token)
def logout_all(user: CurrentUser, repos: Repos) -> Token:
    """Cierra la sesión en todos los dispositivos. Devuelve un token nuevo para que
    este navegador siga dentro."""
    user.session_version += 1
    repos.users.update(user)
    return Token(access_token=session_token(user))


# ── Google OAuth2 (Authorization Code) ───────────────────────────
@router.get("/google/login")
def google_login() -> RedirectResponse:
    if not settings.google_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Login con Google no disponible")
    # Anti-CSRF de login (S14): el `state` lleva el hash de un nonce que solo tiene
    # este navegador (cookie). Un callback con un `state` ajeno no trae la cookie.
    nonce = new_reset_token()
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": _google_redirect_uri(),
        "response_type": "code",
        "scope": "openid email profile",
        "state": sign_state({"k": "google", "n": hash_token(nonce)}),
        "access_type": "online",
        "prompt": "select_account",
    }
    response = RedirectResponse(f"{GOOGLE_AUTH_URL}?{urllib.parse.urlencode(params)}")
    response.set_cookie(
        GOOGLE_NONCE_COOKIE, nonce, max_age=600, path="/api/auth/google", httponly=True,
        secure=settings.public_base_url.startswith("https://"), samesite="lax",
    )
    return response


def _login_error(code: str) -> RedirectResponse:
    """Vuelve a la pantalla de login con un código de error legible por la SPA."""
    return RedirectResponse(f"{settings.public_base_url.rstrip('/')}/login?error={code}")


def _google_state_ok(state: str, request: Request) -> bool:
    payload = verify_state(state)
    nonce = request.cookies.get(GOOGLE_NONCE_COOKIE, "")
    return bool(payload and nonce and tokens_match(nonce, str(payload.get("n", ""))))


@router.get("/google/callback")
def google_callback(
    request: Request, repos: Repos, code: str = "", state: str = "", error: str = ""
) -> RedirectResponse:
    if not settings.google_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Login con Google no disponible")
    if error or not code or not _google_state_ok(state, request):
        # `error`: el usuario canceló en Google. Sin cookie o con otro nonce: el
        # enlace no salió de este navegador (o caducó).
        return _without_nonce(_login_error("google_cancelled" if error else "google_failed"))

    # 1) Intercambiar el code por tokens.
    token_body = urllib.parse.urlencode(
        {
            "code": code,
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "redirect_uri": _google_redirect_uri(),
            "grant_type": "authorization_code",
        }
    ).encode()
    try:
        with urllib.request.urlopen(
            urllib.request.Request(GOOGLE_TOKEN_URL, data=token_body, method="POST"), timeout=10
        ) as resp:
            tokens = json.loads(resp.read().decode())
        access_token = tokens["access_token"]
        # 2) Userinfo (sub, email, email_verified, name).
        with urllib.request.urlopen(
            urllib.request.Request(
                GOOGLE_USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"}
            ),
            timeout=10,
        ) as resp:
            info = json.loads(resp.read().decode())
    except Exception:  # noqa: BLE001
        logger.exception("Fallo en el intercambio OAuth de Google")
        return _without_nonce(_login_error("google_failed"))

    try:
        user = resolve_google_user(info, repos)
    except GoogleLoginRefused as exc:
        return _without_nonce(_login_error(exc.code))

    repos.events.record_login(LoginEvent(user_id=user.id, email=user.email, ip=client_ip(request)))
    jwt_token = session_token(user)
    return _without_nonce(RedirectResponse(
        f"{settings.public_base_url.rstrip('/')}/auth/callback#access_token={jwt_token}"
    ))


def _without_nonce(response: RedirectResponse) -> RedirectResponse:
    """El nonce es de un solo uso."""
    response.delete_cookie(GOOGLE_NONCE_COOKIE, path="/api/auth/google")
    return response


class GoogleLoginRefused(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def resolve_google_user(info: dict, repos) -> User:
    """Usuario de Musix para un `userinfo` de Google (lo crea/enlaza si procede).

    Reglas (registro cerrado):
      • El email debe venir verificado por Google; si no, no se enlaza ni se crea nada.
      • Cuenta existente (por `sub` o por email) → entra.
      • Sin cuenta → solo se crea si es superadmin, tiene una invitación vigente,
        o el registro público está abierto.
    """
    sub = info.get("sub")
    email = (info.get("email") or "").strip()
    if not sub or not email:
        raise GoogleLoginRefused("google_failed")
    if str(info.get("email_verified", "")).lower() != "true":
        raise GoogleLoginRefused("email_not_verified")

    superadmin = is_superadmin_email(email)
    user = repos.users.get_by_google_sub(sub)
    if user is None:
        user = repos.users.get_by_email(email)
        if user is None:
            invitation = valid_invitation(repos, email)
            if superadmin:
                role = "admin"
            elif invitation is not None:
                role = invitation.role
            elif settings.allow_registration:
                role = DEFAULT_ROLE
            else:
                raise GoogleLoginRefused("not_invited")
            user = User(
                email=email,
                hashed_password="",  # cuenta solo-Google
                role=role,
                display_name=info.get("name") or email.split("@")[0],
                google_sub=sub,
            )
            try:
                repos.users.create(user)
            except ValueError as exc:
                raise GoogleLoginRefused("google_failed") from exc
            if invitation is not None:
                repos.invitations.delete(email)
            return user
        if not user.google_sub:
            user.google_sub = sub
            if superadmin and user.role != "admin":
                # Esa cuenta pudo crearla otra persona con el registro abierto (no
                # verificaba el email): al convertirla en superadmin se invalida su
                # contraseña. El dueño real entra con Google o la restablece por email.
                user.hashed_password = ""
            repos.users.update(user)

    # El superadmin siempre es admin (Google ya verificó que el email es suyo).
    if superadmin and user.role != "admin":
        old_role = user.role
        user.role = "admin"
        repos.users.update(user)
        repos.stats.bump(role_deltas={old_role: -1, "admin": 1})
    return user

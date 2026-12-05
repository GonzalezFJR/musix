import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import Argon2Error, InvalidHashError

from .config import get_settings

settings = get_settings()
_ph = PasswordHasher()

# Tipos de token firmados con SECRET_KEY. Cada uno solo vale para su uso: un
# `state` de OAuth no sirve como sesión, ni (en el futuro) un token de MCP como
# sesión web. Los tokens de sesión emitidos antes de introducir `typ` no lo
# llevan; se siguen aceptando hasta que caduquen (7 días).
TOKEN_ACCESS = "access"
TOKEN_STATE = "state"


def hash_password(password: str) -> str:
    return _ph.hash(password)


def verify_password(password: str, hashed: str) -> bool:
    # Las cuentas solo-Google no tienen hash (""), y un hash corrupto lanza
    # InvalidHashError (no VerifyMismatchError): ambos casos son "no coincide".
    if not hashed or not password:
        return False
    try:
        return _ph.verify(hashed, password)
    except (Argon2Error, InvalidHashError):
        return False


def create_access_token(subject: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.access_token_expire_minutes)
    payload = {"sub": subject, "exp": expire, "typ": TOKEN_ACCESS}
    return jwt.encode(payload, settings.secret_key, algorithm=settings.algorithm)


def decode_token(token: str) -> str | None:
    """Devuelve el `sub` de un token de SESIÓN válido (o None)."""
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
    except jwt.PyJWTError:
        return None
    if payload.get("typ", TOKEN_ACCESS) != TOKEN_ACCESS:
        return None
    return payload.get("sub")


def new_reset_token() -> str:
    """Secreto urlsafe no adivinable para enlaces de recuperación / invitación."""
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    """Hash de un secreto de alta entropía (invitaciones) para guardarlo en BD."""
    return hashlib.sha256(token.encode()).hexdigest()


def tokens_match(token: str, token_hash: str) -> bool:
    return secrets.compare_digest(hash_token(token), token_hash)


def sign_state(data: dict, *, expires_minutes: int = 10) -> str:
    """Firma un `state` corto para el flujo OAuth (anti-CSRF)."""
    expire = datetime.now(timezone.utc) + timedelta(minutes=expires_minutes)
    payload = {**data, "exp": expire, "typ": TOKEN_STATE}
    return jwt.encode(payload, settings.secret_key, algorithm=settings.algorithm)


def verify_state(token: str) -> dict | None:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
    except jwt.PyJWTError:
        return None
    return payload if payload.get("typ") == TOKEN_STATE else None


# ── Tokens personales (MCP) ──────────────────────────────────────
# Prefijo reconocible: permite a los escáneres de secretos detectarlos y deja claro
# qué es si aparece en un log. El resto son 32 bytes aleatorios.
PAT_PREFIX = "mu6_pat_"


def new_personal_token() -> str:
    return PAT_PREFIX + secrets.token_urlsafe(32)

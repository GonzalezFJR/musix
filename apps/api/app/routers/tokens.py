"""Tokens personales: credenciales de larga vida para conectar clientes MCP.

Se crean desde Ajustes con la sesión web. El secreto se devuelve una sola vez; en
la base de datos solo queda su hash. Un token personal NO sirve como sesión: la API
REST lo rechaza y solo lo acepta el servidor MCP (`/mcp`).
"""

from datetime import timedelta

from fastapi import APIRouter, HTTPException, status

from .. import audit
from ..config import get_settings
from ..deps import McpUser, Repos
from ..access import allowed_scopes
from ..models import SCOPE_AUDIO_RUN, SCOPE_PROJECTS_READ, SCOPE_PROJECTS_WRITE, ApiToken, utcnow
from ..schemas import ApiTokenCreate, ApiTokenCreated, ApiTokenRead
from ..security import PAT_PREFIX, hash_token, new_personal_token

router = APIRouter(prefix="/api/tokens", tags=["tokens"])


def mcp_url() -> str:
    return get_settings().public_base_url.rstrip("/") + "/mcp"


def _read(token: ApiToken) -> ApiTokenRead:
    return ApiTokenRead(**token.model_dump(exclude={"token_hash", "user_id"}))


@router.get("", response_model=list[ApiTokenRead])
def list_tokens(user: McpUser, repos: Repos) -> list[ApiTokenRead]:
    return [_read(t) for t in repos.api_tokens.list_for_user(user.id)]


@router.post("", response_model=ApiTokenCreated, status_code=status.HTTP_201_CREATED)
def create_token(data: ApiTokenCreate, user: McpUser, repos: Repos) -> ApiTokenCreated:
    settings = get_settings()
    now = utcnow()
    alive = [t for t in repos.api_tokens.list_for_user(user.id) if not t.expires_at or t.expires_at > now]
    if len(alive) >= settings.mcp_max_tokens_per_user:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Ya tienes {len(alive)} tokens activos. Revoca alguno antes de crear otro.",
        )
    secret = new_personal_token()
    token = ApiToken(
        user_id=user.id,
        name=data.name.strip(),
        token_hash=hash_token(secret),
        prefix=secret[: len(PAT_PREFIX) + 4],
        scopes=[SCOPE_PROJECTS_READ] + ([SCOPE_PROJECTS_WRITE] if data.write else [])
        + ([SCOPE_AUDIO_RUN] if data.audio and SCOPE_AUDIO_RUN in allowed_scopes(user) else []),
        created_at=now,
        expires_at=now + timedelta(days=data.expires_in_days) if data.expires_in_days else None,
    )
    repos.api_tokens.create(token)
    audit.record(repos, user, "token.create", user.email, f"{token.name} ({' '.join(token.scopes)})")
    return ApiTokenCreated(**_read(token).model_dump(), token=secret, mcp_url=mcp_url())


@router.delete("/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_token(token_id: str, user: McpUser, repos: Repos) -> None:
    token = next((t for t in repos.api_tokens.list_for_user(user.id) if t.id == token_id), None)
    if token is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Token no encontrado")
    repos.api_tokens.delete(token)
    audit.record(repos, user, "token.revoke", user.email, token.name)

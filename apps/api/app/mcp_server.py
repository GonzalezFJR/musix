"""Servidor MCP de Musix (fase M1: solo lectura, con token personal).

Vive dentro del proceso FastAPI y reutiliza repositorios, almacenamiento y el
sidecar `score-engine`. Musix no hace inferencia: el modelo lo pone el cliente del
usuario (Claude Code, Claude, ChatGPT…) y aquí solo se exponen herramientas.

  • Transporte: Streamable HTTP en `/mcp`, sin estado y con respuestas JSON.
  • Autenticación: `Authorization: Bearer …` con un token personal (`mu6_pat_…`,
    creado en Ajustes) o con un token OAuth emitido por Musix (`services/oauth.py`).
    Sin token válido → 401 con `WWW-Authenticate` (RFC 9728).
  • Autorización: en CADA petición se comprueba el rol actual del usuario
    (`MCP_ROLES`), así que degradar a alguien o revocar su token corta al instante.
  • Coste acotado: nunca se devuelve una partitura entera. Se entra por
    `get_score_overview` y se lee por rangos con `read_bars`.

Ver docs/MCP.md (uso) y docs/PLAN-MEJORAS-Y-MCP.md, sección 6 (diseño y fases).
"""

from __future__ import annotations

import json
import logging
import time
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from datetime import timedelta
from typing import Annotated, Iterator, Literal, Optional

import anyio.to_thread
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from pydantic import Field

from .access import has_mcp_access
from .config import get_settings
from .db import Repositories, get_repositories
from .models import SCOPE_PROJECTS_READ, TOKEN_SCOPES, Folder, McpCall, Project, User, utcnow
from .security import PAT_PREFIX, decode_mcp_token, hash_token
from .services import oauth, score_engine, score_store
from .services.ratelimit import RateLimiter

logger = logging.getLogger(__name__)
settings = get_settings()

MCP_PATH = "/mcp"
# Tope de caracteres del contenido de `read_bars` (~4 caracteres por token): deja
# margen bajo el límite de 25.000 tokens por resultado de Claude Code.
MAX_READ_CHARS = 24000
DEFAULT_READ_BARS = 16
# `last_used_at` se persiste como mucho cada tanto, no en cada llamada.
_TOUCH_EVERY = timedelta(minutes=5)

limiter = RateLimiter(settings.mcp_calls_per_minute, 60)

INSTRUCTIONS = """\
Musix (mu6.es) is a web editor for sheet music and guitar tablature. This server gives \
read access to the signed-in user's own projects.

How to read a score without wasting tokens:
1. `list_projects` to find the project, then `get_score_overview` for its tracks, bar \
count, tempo/time/key changes, sections and which bars each track actually plays.
2. `read_bars` for one track and a bar range (16 bars by default). Never try to read a \
whole score at once; follow `nextFrom` to continue.

Conventions: track and bar indices are 0-based (the editor shows bar N as N+1). \
`read_bars` returns alphaTex by default: each beat is `fret.string.duration` for \
tablature (string 1 = highest-pitched) or `pitch.duration` for standard notation \
(e.g. `c4.8`), `r` is a rest, chords are `(a b c).duration`, durations are 1, 2, 4, 8, \
16…, effects go in `{}` and bars are separated by `|` and labelled `// bar N`.
"""


# ── Autenticación ────────────────────────────────────────────────
def _access(token: str, user: User, *, token_id: str, token_name: str, client_id: str,
            scopes: list[str], expires_at: Optional[int]) -> AccessToken:
    return AccessToken(
        token=token,
        client_id=client_id,
        scopes=scopes,
        expires_at=expires_at,
        subject=user.id,
        # El usuario ya cargado viaja con la petición: las herramientas no lo releen.
        claims={
            "user": user.model_dump(mode="json", exclude={"hashed_password"}),
            "token_id": token_id,
            "token_name": token_name,
        },
    )


def _verify_oauth(token: str) -> Optional[AccessToken]:
    """Token de acceso OAuth: firma, `typ`, audiencia y emisor; y además, en cada
    petición, que la concesión siga viva y el usuario conserve el acceso."""
    payload = decode_mcp_token(token, audience=oauth.resource_url(), issuer=oauth.issuer())
    if payload is None:
        return None  # incluye los JWT de sesión web
    repos = get_repositories()
    grant = repos.oauth.get_grant(payload["sub"], payload["gid"])
    if grant is None:
        return None
    user = repos.users.get_by_id(grant.user_id)
    if user is None or not has_mcp_access(user):
        return None
    now = utcnow()
    if grant.last_used_at is None or now - grant.last_used_at > _TOUCH_EVERY:
        grant.last_used_at = now
        try:
            repos.oauth.touch_grant(grant)
        except Exception:  # noqa: BLE001
            logger.exception("No se pudo actualizar last_used_at de la conexión %s", grant.id)
    scopes = [s for s in str(payload.get("scope", "")).split() if s in grant.scopes]
    return _access(token, user, token_id=grant.id, token_name=grant.client_name,
                   client_id=grant.client_id, scopes=scopes, expires_at=int(payload["exp"]))


def _verify(token: str) -> Optional[AccessToken]:
    if not token.startswith(PAT_PREFIX):
        return _verify_oauth(token)
    repos = get_repositories()
    record = repos.api_tokens.get_by_hash(hash_token(token))
    now = utcnow()
    if record is None or (record.expires_at and record.expires_at <= now):
        return None
    user = repos.users.get_by_id(record.user_id)
    if user is None or not has_mcp_access(user):
        return None
    if record.last_used_at is None or now - record.last_used_at > _TOUCH_EVERY:
        record.last_used_at = now
        try:
            repos.api_tokens.touch(record)
        except Exception:  # noqa: BLE001 — no es motivo para rechazar la petición
            logger.exception("No se pudo actualizar last_used_at del token %s", record.id)
    return _access(token, user, token_id=record.id, token_name=record.name, client_id=record.id,
                   scopes=list(record.scopes),
                   expires_at=int(record.expires_at.timestamp()) if record.expires_at else None)


class PersonalTokenVerifier:
    async def verify_token(self, token: str) -> Optional[AccessToken]:
        return await anyio.to_thread.run_sync(_verify, token)


# ── Envoltorio común de las herramientas ─────────────────────────
@dataclass
class _Call:
    user: User
    repos: Repositories
    chars: int = 0

    def text(self, value: str) -> str:
        self.chars = len(value)
        return value

    def json(self, value: object) -> str:
        return self.text(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


@contextmanager
def _call(tool: str, scope: str = SCOPE_PROJECTS_READ) -> Iterator[_Call]:
    """Identifica al usuario, aplica permisos y límite, y registra la llamada."""
    access = get_access_token()
    if access is None or not access.claims:
        raise ToolError("Not authenticated.")
    user = User(**access.claims["user"])
    call = _Call(user=user, repos=get_repositories())
    started = time.monotonic()
    error = ""
    try:
        if scope not in access.scopes:
            raise ToolError(f"This token lacks the `{scope}` permission.")
        if not limiter.allow(user.id):
            raise ToolError(
                f"Rate limit reached ({settings.mcp_calls_per_minute} calls per minute). Wait and retry."
            )
        yield call
    except ToolError as exc:
        error = str(exc)
        raise
    except score_engine.ScoreEngineError as exc:
        error = str(exc)
        raise ToolError(error) from exc
    except score_engine.ScoreEngineUnavailable as exc:
        error = f"score-engine: {exc}"
        raise ToolError("The score engine is temporarily unavailable. Try again later.") from exc
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"[:300]
        raise
    finally:
        try:
            call.repos.mcp_log.record(
                McpCall(
                    user_id=user.id,
                    email=user.email,
                    token_id=str(access.claims.get("token_id", "")),
                    token_name=str(access.claims.get("token_name", "")),
                    tool=tool,
                    ok=not error,
                    error=error[:300],
                    duration_ms=int((time.monotonic() - started) * 1000),
                    chars=call.chars,
                )
            )
        except Exception:  # noqa: BLE001 — el registro nunca debe tumbar la llamada
            logger.exception("No se pudo registrar la llamada MCP %s", tool)


def _project_url(project_id: str) -> str:
    return f"{settings.public_base_url.rstrip('/')}/projects/{project_id}"


def _owned(call: _Call, project_id: str) -> Project:
    project = call.repos.projects.get_owned(project_id, call.user.id)
    if project is None:
        raise ToolError(f"Project `{project_id}` not found. Use list_projects to get valid ids.")
    return project


def _score_bytes(project: Project) -> bytes:
    raw = score_store.load_raw(project)
    if raw is None:
        raise ToolError("This project has no score yet (it is empty).")
    return raw


def _folder_paths(folders: list[Folder]) -> dict[str, str]:
    by_id = {f.id: f for f in folders}

    def path(folder: Folder, depth: int = 0) -> str:
        parent = by_id.get(folder.parent_id or "")
        if parent is None or depth > 32:  # tope por si hubiera un ciclo
            return folder.name
        return f"{path(parent, depth + 1)}/{folder.name}"

    return {f.id: path(f) for f in folders}


def _project_summary(p: Project, paths: dict[str, str]) -> dict:
    out: dict = {"id": p.id, "title": p.title}
    if p.artist:
        out["artist"] = p.artist
    if p.folder_id:
        out["folder"] = paths.get(p.folder_id, p.folder_id)
    if not p.has_score:
        out["empty"] = True
    out["updated_at"] = p.updated_at.isoformat(timespec="seconds")
    return out


READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


# ── Servidor y herramientas ──────────────────────────────────────
def build_server() -> MCPServer:
    base = settings.public_base_url.rstrip("/")
    server = MCPServer(
        "Musix",
        title="Musix",
        instructions=INSTRUCTIONS,
        website_url=base,
        token_verifier=PersonalTokenVerifier(),
        auth=AuthSettings(
            # Musix es su propio servidor de autorización (services/oauth.py).
            issuer_url=base,
            resource_server_url=base + MCP_PATH,
            # La audiencia de los tokens OAuth la comprueba `_verify_oauth`.
            validate_token_resource=False,
            # Se anuncian en los metadatos del recurso; todo token debe tenerlos.
            required_scopes=list(TOKEN_SCOPES),
        ),
    )

    @server.tool(
        title="List projects",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "List the user's Musix projects (scores), most recently edited first. "
            "Returns id, title, artist, folder path and last update. Paginated."
        ),
    )
    def list_projects(
        query: Annotated[str, Field(description="Case-insensitive text to match in title or artist.")] = "",
        folder_id: Annotated[
            Optional[str],
            Field(description="Only projects directly inside this folder (id from list_folders)."),
        ] = None,
        limit: Annotated[int, Field(ge=1, le=100)] = 50,
        offset: Annotated[int, Field(ge=0)] = 0,
    ) -> str:
        with _call("list_projects") as c:
            projects = c.repos.projects.list_for_owner(c.user.id)
            paths = _folder_paths(c.repos.folders.list_for_owner(c.user.id))
            needle = query.strip().lower()
            if needle:
                projects = [p for p in projects if needle in p.title.lower() or needle in p.artist.lower()]
            if folder_id:
                projects = [p for p in projects if p.folder_id == folder_id]
            projects.sort(key=lambda p: p.updated_at, reverse=True)
            page = projects[offset : offset + limit]
            out: dict = {"total": len(projects), "projects": [_project_summary(p, paths) for p in page]}
            if offset + limit < len(projects):
                out["next_offset"] = offset + limit
            return c.json(out)

    @server.tool(
        title="Get project details",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Metadata of one project: title, artist, description, folder, dates and the link "
            "to open it in the Musix editor. Does not include the music; use get_score_overview."
        ),
    )
    def get_project(project_id: str) -> str:
        with _call("get_project") as c:
            p = _owned(c, project_id)
            paths = _folder_paths(c.repos.folders.list_for_owner(c.user.id))
            out = _project_summary(p, paths)
            out.update(
                description=p.description,
                has_score=p.has_score,
                original_filename=p.original_filename,
                created_at=p.created_at.isoformat(timespec="seconds"),
                url=_project_url(p.id),
            )
            return c.json(out)

    @server.tool(
        title="List folders",
        annotations=READ_ONLY,
        structured_output=False,
        description="List the user's folders with their full path and how many projects each one holds.",
    )
    def list_folders() -> str:
        with _call("list_folders") as c:
            folders = c.repos.folders.list_for_owner(c.user.id)
            paths = _folder_paths(folders)
            counts: dict[str, int] = {}
            for p in c.repos.projects.list_for_owner(c.user.id):
                if p.folder_id:
                    counts[p.folder_id] = counts.get(p.folder_id, 0) + 1
            rows = [
                {"id": f.id, "path": paths[f.id], "parent_id": f.parent_id, "projects": counts.get(f.id, 0)}
                for f in folders
            ]
            rows.sort(key=lambda r: r["path"].lower())
            return c.json({"folders": rows})

    @server.tool(
        title="Get score overview",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Structure of a project's score WITHOUT the notes: metadata, number of bars, tracks "
            "(index, name, MIDI program, notation, tuning, and `activeBars`: the bar ranges where "
            "the track plays), plus changes of time signature, tempo and key, section markers and "
            "repeats. Always call this before read_bars. Indices are 0-based. `etag` identifies "
            "this version of the score."
        ),
    )
    def get_score_overview(project_id: str) -> str:
        with _call("get_score_overview") as c:
            p = _owned(c, project_id)
            raw = _score_bytes(p)
            out = {"project_id": p.id, "url": _project_url(p.id), "etag": score_store.etag_of(raw)}
            out.update(score_engine.overview(raw))
            return c.json(out)

    @server.tool(
        title="Read bars",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Read the notes of ONE track over a range of bars (0-based, inclusive). By default "
            f"{DEFAULT_READ_BARS} bars from `from_bar`. Output is a JSON header line followed by "
            "the music in alphaTex (compact text; see the server instructions), or a single JSON "
            "object when format is `ir`. If the range does not fit, it is shortened: the header "
            "then has `truncated` and `nextFrom` tells where to continue. `context` gives the "
            "tempo, time signature, key and section in force at `from`. `tiedIn` counts notes "
            "tied from before the range (shown as plain notes)."
        ),
    )
    def read_bars(
        project_id: str,
        track: Annotated[int, Field(ge=0, description="Track index from get_score_overview.")],
        from_bar: Annotated[int, Field(ge=0, description="First bar, 0-based.")] = 0,
        to_bar: Annotated[
            Optional[int], Field(ge=0, description="Last bar, inclusive. Default: from_bar + 15.")
        ] = None,
        format: Annotated[
            Literal["alphatex", "ir"],
            Field(description="`alphatex` (compact, default) or `ir` (verbose JSON, ~5x larger)."),
        ] = "alphatex",
    ) -> str:
        with _call("read_bars") as c:
            p = _owned(c, project_id)
            raw = _score_bytes(p)
            data = score_engine.read_bars(
                raw,
                track=track,
                from_bar=from_bar,
                to_bar=from_bar + DEFAULT_READ_BARS - 1 if to_bar is None else to_bar,
                fmt=format,
                max_chars=MAX_READ_CHARS,
            )
            content = data.pop("content")
            header = {"project_id": p.id, "etag": score_store.etag_of(raw), **data}
            if format == "ir":
                header["content"] = json.loads(content)
                return c.json(header)
            return c.text(json.dumps(header, ensure_ascii=False, separators=(",", ":")) + "\n\n" + content)

    return server


class McpEndpoint:
    """App ASGI que la API principal cuelga en `/mcp` y en la ruta de metadatos.

    El gestor de sesiones del SDK solo puede arrancarse una vez por instancia, así que
    la app interna se (re)construye en cada arranque (`run`), que el *lifespan* de
    FastAPI debe mantener abierto.
    """

    def __init__(self) -> None:
        self._server = build_server()
        self._app = self._build()
        self.paths = [route.path for route in self._app.routes]
        self._running = False

    def _build(self):
        return self._server.streamable_http_app(
            streamable_http_path=MCP_PATH,
            json_response=True,
            stateless_http=True,
            # La protección anti DNS-rebinding del SDK es para servidores en localhost
            # con credenciales ambientales. Aquí toda petición exige un token Bearer
            # explícito y el Host lo fija el proxy, así que no aporta y se desactiva.
            transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
        )

    @asynccontextmanager
    async def run(self):
        self._app = self._build()
        async with self._server.session_manager.run():
            self._running = True
            try:
                yield
            finally:
                self._running = False

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http" and not self._running:
            from starlette.responses import JSONResponse

            await JSONResponse({"detail": "MCP no disponible"}, status_code=503)(scope, receive, send)
            return
        await self._app(scope, receive, send)

"""Servidor MCP de Musix: lectura (M1), OAuth (M2) y escritura con historial (M3).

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
    `get_score_overview` y se lee por rangos con `read_bars`; las escrituras
    devuelven solo lo que tocaron.
  • Escritura segura: toda escritura de partitura exige el `etag` que el cliente
    leyó (si otro la cambió entretanto, se rechaza) y deja una versión en el
    historial, que el usuario o el propio cliente pueden restaurar.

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

from . import audit
from .access import has_experimental_access, has_mcp_access
from .config import get_settings
from .db import Repositories, get_repositories
from .models import (
    SCOPE_AUDIO_RUN,
    SCOPE_PROJECTS_READ,
    SCOPE_PROJECTS_WRITE,
    TOKEN_SCOPES,
    Folder,
    McpCall,
    Project,
    User,
    utcnow,
)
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
write_limiter = RateLimiter(settings.mcp_writes_per_hour, 3600)
# Tope del extracto que devuelven las escrituras (lo afectado, en alphaTex).
WRITE_PREVIEW_CHARS = 6000

INSTRUCTIONS = """\
Musix (mu6.es) is a web editor for sheet music and guitar tablature. This server gives \
access to the signed-in user's own projects.

How to read a score without wasting tokens:
1. `list_projects` to find the project, then `get_score_overview` for its tracks, bar \
count, tempo/time/key changes, sections and which bars each track actually plays.
2. `read_bars` for one track and a bar range (16 bars by default). Never try to read a \
whole score at once; follow `nextFrom` to continue.

How to write (needs the `projects:write` permission):
- `write_bars` rewrites a bar range of one track from alphaTex: the cheapest way to \
compose or change music. Read the range first, edit the text, send it back. Only what \
you changed is modified; the rest of the score keeps every detail.
- `apply_score_ops` for structural or surgical edits (add tracks or bars, time \
signatures, sections, single notes).
- Every score write needs `expected_etag` (from get_score_overview, read_bars or your \
previous write) and returns the new `etag`: use it for the next write. If the user edited \
the score meanwhile the write is rejected: read again and redo the change.
- Every write is saved in the project history. `list_versions` and `restore_version` \
undo changes. The user sees the result in the editor (link in `url`).
- Ask before deleting projects or rewriting music the user did not ask you to change.

Files (files cannot travel through the chat, so they go through short-lived links):
- To bring in a score or an audio file the user has, `create_upload_link` and give them \
`page_url`; then `get_upload`. `import_from_url` takes a public https link to a score file.
- `export_project` gives a download link (Guitar Pro, MuseScore, MIDI, alphaTex, mu6).

Audio (needs `audio:run`; runs in the background, so start a job and then poll \
`get_audio_job` with `wait_seconds`):
- Transcribe a recording into an editable score: upload it with `create_upload_link` kind \
`audio` and engine `basic-pitch` (or `start_audio_job` with a YouTube or https link), wait \
for the job, then `audio_job_to_project`. Automatic transcription is approximate: tell the \
user to review it, and offer to clean it up with read_bars/write_bars.
- `render_audio` turns a project into an MP3; `list_audio_engines` shows tempo/key \
analysis and other engines installed.

Conventions: track and bar indices are 0-based (the editor shows bar N as N+1). \
alphaTex: each beat is `fret.string.duration` for tablature (string 1 = highest-pitched) \
or `pitch.duration` for standard notation (e.g. `C4.8`), `r` is a rest, chords are \
`(a b c).duration`, durations are 1, 2, 4, 8, 16…, `{t}` after a note ties it to the \
previous one, effects go in `{}` and bars are separated by `|` and labelled `// bar N`. \
`apply_score_ops` numbers strings the same way (1 = highest-pitched).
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
    client: str = ""  # nombre del token o de la app conectada (para el historial)
    scopes: tuple[str, ...] = ()
    chars: int = 0

    def require(self, scope: str) -> None:
        """Segundo permiso para herramientas que necesitan dos (p. ej. audio → proyecto)."""
        if scope not in self.scopes:
            raise ToolError(f"This token lacks the `{scope}` permission.")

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
    call = _Call(user=user, repos=get_repositories(), client=str(access.claims.get("token_name", "")),
                 scopes=tuple(access.scopes))
    started = time.monotonic()
    error = ""
    try:
        call.require(scope)
        if scope == SCOPE_AUDIO_RUN and not has_experimental_access(user):
            raise ToolError("Audio jobs are not available for this account yet (experimental feature).")
        if not limiter.allow(user.id):
            raise ToolError(
                f"Rate limit reached ({settings.mcp_calls_per_minute} calls per minute). Wait and retry."
            )
        if scope == SCOPE_PROJECTS_WRITE and not write_limiter.allow(user.id):
            raise ToolError(
                f"Write limit reached ({settings.mcp_writes_per_hour} writes per hour). Try again later."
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


def _stored(project: Project) -> score_store.StoredScore:
    stored = score_store.load(project)
    if stored is None:
        raise ToolError("This project has no score yet (it is empty).")
    return stored


def _check_etag(project: Project, stored: Optional[score_store.StoredScore], expected: Optional[str]) -> None:
    current = stored.etag if stored else None
    if current is not None and not expected:
        raise ToolError(
            "`expected_etag` is required: take it from get_score_overview, read_bars or your last write."
        )
    if current is not None and expected != current:
        raise ToolError(
            f"The score changed since you read it (etag is now `{current}`, you sent `{expected}`). "
            "Read the bars again, redo the change on the current version and retry."
        )


def _label(call: _Call, text: str) -> str:
    return f"{text} · {call.client}" if call.client else text


def _save_score(call: _Call, project: Project, score: dict, stored, label: str) -> str:
    """Guarda una escritura del MCP: condicional, con versión en el historial."""
    try:
        etag = score_store.save(project, score, repos=call.repos, source="mcp", label=_label(call, label),
                                expected=stored, canonical=True)
    except score_store.ScoreConflict as exc:
        raise ToolError(
            "The score changed while you were writing (probably the user saved in the editor). "
            "Read it again and retry."
        ) from exc
    project.has_score = True
    project.updated_at = utcnow()
    call.repos.projects.update(project)
    return etag


def _parse_tuning(tuning: Optional[list[str]]) -> Optional[list]:
    if not tuning:
        return None
    out: list = []
    for t in tuning:
        t = str(t).strip()
        out.append(int(t) if t.lstrip("-").isdigit() else t)
    return out


def _folder(call: _Call, folder_id: Optional[str]) -> Optional[str]:
    if folder_id and call.repos.folders.get_owned(folder_id, call.user.id) is None:
        raise ToolError(f"Folder `{folder_id}` not found. Use list_folders to get valid ids.")
    return folder_id or None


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
# Las escrituras de partitura se pueden deshacer (historial): no se marcan destructivas.
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)


# ── Servidor y herramientas ──────────────────────────────────────
class MusixServer(MCPServer):
    """El catálogo depende de los permisos del token: sin `audio:run` (cuentas
    `standard`) no se listan las herramientas de audio. Llamarlas igualmente da
    error en `_call`; esto solo evita gastar contexto del cliente en ellas."""

    async def list_tools(self):
        from .mcp_files import AUDIO_TOOLS

        tools = await super().list_tools()
        access = get_access_token()
        if (access is not None and access.claims and SCOPE_AUDIO_RUN in (access.scopes or [])
                and has_experimental_access(User(**access.claims["user"]))):
            return tools
        return [t for t in tools if t.name not in AUDIO_TOOLS]


def build_server() -> MCPServer:
    base = settings.public_base_url.rstrip("/")
    from .mcp_viewer import build_apps

    server = MusixServer(
        "Musix",
        extensions=[build_apps()],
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
            # El mínimo para entrar; la escritura se comprueba por herramienta. Los
            # metadatos del recurso (que anuncian todos los scopes) los sirve McpEndpoint.
            required_scopes=[SCOPE_PROJECTS_READ],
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
            stored = _stored(p)
            out = {"project_id": p.id, "url": _project_url(p.id), "etag": stored.etag}
            out.update(score_engine.overview(stored.raw))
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
            stored = _stored(p)
            data = score_engine.read_bars(
                stored.raw,
                track=track,
                from_bar=from_bar,
                to_bar=from_bar + DEFAULT_READ_BARS - 1 if to_bar is None else to_bar,
                fmt=format,
                max_chars=MAX_READ_CHARS,
                strings_from_top=True,
            )
            content = data.pop("content")
            header = {"project_id": p.id, "etag": stored.etag, **data}
            if format == "ir":
                header["content"] = json.loads(content)
                return c.json(header)
            return c.text(json.dumps(header, ensure_ascii=False, separators=(",", ":")) + "\n\n" + content)

    # ── Escritura: biblioteca ────────────────────────────────────
    @server.tool(
        title="Create project",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Create a new project with a minimal score: one track, one empty 4/4 bar. Then add "
            "music with write_bars and structure with apply_score_ops. For tablature give "
            "`tuning` (note names from the highest-pitched string down, e.g. standard guitar "
            '["E4","B3","G3","D3","A2","E2"]); without it the track uses standard notation. '
            "Returns the project id, its `etag` and the editor link."
        ),
    )
    def create_project(
        title: Annotated[str, Field(min_length=1, max_length=200)],
        artist: Annotated[str, Field(max_length=200)] = "",
        folder_id: Annotated[Optional[str], Field(description="Folder id from list_folders; default: root.")] = None,
        tempo: Annotated[int, Field(ge=20, le=400)] = 120,
        track_name: Annotated[str, Field(max_length=100)] = "Track 1",
        midi_program: Annotated[
            int, Field(ge=0, le=127, description="General MIDI program, e.g. 0 piano, 25 steel guitar, 33 bass.")
        ] = 0,
        tuning: Annotated[Optional[list[str]], Field(max_length=10)] = None,
    ) -> str:
        with _call("create_project", SCOPE_PROJECTS_WRITE) as c:
            folder = _folder(c, folder_id)
            meta = {"title": title.strip(), "artist": artist.strip(), "tempo": tempo,
                    "trackName": track_name.strip() or "Track 1", "program": midi_program}
            parsed = _parse_tuning(tuning)
            if parsed:
                meta["tuning"] = parsed
            score = score_engine.new_score(meta)["score"]
            project = c.repos.projects.create(
                Project(owner_id=c.user.id, title=title.strip(), artist=artist.strip(), folder_id=folder)
            )
            etag = _save_score(c, project, score, None, "create_project")
            audit.record(c.repos, c.user, "mcp.project.create", project.id, _label(c, project.title))
            return c.json({"project_id": project.id, "etag": etag, "url": _project_url(project.id),
                           "bars": 1, "tracks": [{"index": 0, "name": meta["trackName"]}]})

    @server.tool(
        title="Update project details",
        annotations=WRITE,
        structured_output=False,
        description="Change a project's title, artist or description (not the music). Omitted fields stay.",
    )
    def update_project(
        project_id: str,
        title: Annotated[Optional[str], Field(min_length=1, max_length=200)] = None,
        artist: Annotated[Optional[str], Field(max_length=200)] = None,
        description: Annotated[Optional[str], Field(max_length=2000)] = None,
    ) -> str:
        with _call("update_project", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            if title is not None:
                p.title = title.strip()
            if artist is not None:
                p.artist = artist.strip()
            if description is not None:
                p.description = description.strip()
            p.updated_at = utcnow()
            c.repos.projects.update(p)
            paths = _folder_paths(c.repos.folders.list_for_owner(c.user.id))
            return c.json(_project_summary(p, paths))

    @server.tool(
        title="Move project",
        annotations=WRITE,
        structured_output=False,
        description="Move a project into a folder (id from list_folders), or to the root with folder_id null.",
    )
    def move_project(project_id: str, folder_id: Optional[str] = None) -> str:
        with _call("move_project", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            p.folder_id = _folder(c, folder_id)
            c.repos.projects.update(p)
            paths = _folder_paths(c.repos.folders.list_for_owner(c.user.id))
            return c.json(_project_summary(p, paths))

    @server.tool(
        title="Create folder",
        annotations=WRITE,
        structured_output=False,
        description="Create a folder, optionally inside another one (parent_id from list_folders).",
    )
    def create_folder(
        name: Annotated[str, Field(min_length=1, max_length=100)],
        parent_id: Optional[str] = None,
    ) -> str:
        with _call("create_folder", SCOPE_PROJECTS_WRITE) as c:
            parent = _folder(c, parent_id)
            folder = c.repos.folders.create(Folder(owner_id=c.user.id, name=name.strip(), parent_id=parent))
            paths = _folder_paths(c.repos.folders.list_for_owner(c.user.id))
            return c.json({"id": folder.id, "path": paths.get(folder.id, folder.name), "parent_id": parent})

    @server.tool(
        title="Delete project",
        annotations=DESTRUCTIVE,
        structured_output=False,
        description=(
            "Move a project to the trash. The user can restore it from Musix for "
            f"{settings.trash_days} days; after that it is deleted for good. Confirm with the user first."
        ),
    )
    def delete_project(project_id: str) -> str:
        with _call("delete_project", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            p.deleted_at = utcnow()
            c.repos.projects.update(p)
            audit.record(c.repos, c.user, "mcp.project.delete", p.id, _label(c, p.title))
            return c.json({"project_id": p.id, "title": p.title, "trashed": True,
                           "restorable_days": settings.trash_days})

    # ── Escritura: partitura ─────────────────────────────────────
    @server.tool(
        title="Write bars",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Rewrite a range of bars of ONE track from alphaTex (the format read_bars returns). "
            "Typical use: read_bars, edit the text, send it back with the same range. Only bars, "
            "voices and bar settings that differ from what read_bars returned are changed; "
            "everything else keeps its exact original content (effects alphaTex cannot express "
            "included). The text may omit the track header: the track's tuning and staves are "
            "used. It must contain exactly to_bar-from_bar+1 bars separated by `|` (missing "
            "trailing bars are left empty). from_bar may equal the bar count to append: the "
            "score grows and the other tracks get empty bars. Time signature, tempo or section "
            "changes in the text apply to all tracks. At most 64 bars per call. Returns the new "
            "`etag`, `changedBars`, `addedBars` and notes per bar; check `warnings`."
        ),
    )
    def write_bars(
        project_id: str,
        track: Annotated[int, Field(ge=0, description="Track index from get_score_overview.")],
        from_bar: Annotated[int, Field(ge=0, description="First bar to rewrite, 0-based.")],
        alphatex: Annotated[str, Field(min_length=1, max_length=100_000, description="The bars in alphaTex.")],
        expected_etag: Annotated[
            Optional[str], Field(description="etag of the version you read (required if the project has a score).")
        ] = None,
        to_bar: Annotated[
            Optional[int], Field(ge=0, description="Last bar, inclusive. Default: as many bars as the text has.")
        ] = None,
    ) -> str:
        with _call("write_bars", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            stored = score_store.load(p)
            _check_etag(p, stored, expected_etag)
            if stored is None:  # proyecto vacío: primero una partitura mínima
                raw = json.dumps(score_engine.new_score({"title": p.title})["score"]).encode()
            else:
                raw = stored.raw
            result = score_engine.write_bars(raw, track=track, from_bar=from_bar, to_bar=to_bar, alphatex=alphatex)
            summary = result["summary"]
            out: dict = {"project_id": p.id, "url": _project_url(p.id)}
            if not summary["changedBars"] and not summary["addedBars"] and stored is not None:
                out.update(etag=stored.etag, unchanged=True, **summary)
                return c.json(out)
            # La etiqueta la lee el usuario en el editor, que numera desde 1.
            a, b = summary["from"] + 1, summary["to"] + 1
            bars = f"compases {a}–{b}" if b != a else f"compás {a}"
            etag = _save_score(c, p, result["score"], stored, f"write_bars: pista {track + 1}, {bars}")
            out.update(etag=etag, **summary)
            return c.json(out)

    @server.tool(
        title="Apply score operations",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Apply a batch of edit operations atomically (all or nothing). Each op is an object "
            "with `op` plus arguments; indices are 0-based; strings are numbered like alphaTex "
            "(1 = highest-pitched). Operations: "
            "setMeta {title?, subtitle?, artist?, album?, music?, words?, tempo?}; "
            "addTrack {name?, midiProgram?, tuning? (note names high→low), percussion?} → {track}; "
            "updateTrack {track, name?, midiProgram?, volume? 0-16, balance? 0-16, mute?, solo?, tuning?}; "
            "removeTrack {track}; "
            "appendBar {numerator?, denominator?} → {bar}; insertBar {at, numerator?, denominator?}; "
            "removeBar {index}; setBarTime {index, numerator, denominator}; "
            "setBarSection {index, text, marker?} (text '' removes it); "
            "addBeat {track, bar, voice?, duration ('quarter', 'eighth'… or 4, 8…), dots?, rest?, "
            "notes?: [{pitch: 'C4' | midi} or {string, fret}, tie?], text?, lyrics?, chord?, tuplet? [3,2]} → {beat} "
            "(the first beat written into an empty bar replaces its placeholder rest); "
            "updateBeat {track, bar, voice?, beat, …same fields}; removeBeat {track, bar, voice?, beat}; "
            "clearBar {track, bar, voice?}; addNote {track, bar, voice?, beat, pitch | string+fret, tie?} → {note}; "
            "updateNote {track, bar, voice?, beat, note, pitch? | string?, fret?, tie?}; "
            "removeNote {track, bar, voice?, beat, note}. "
            "For writing whole bars of music, write_bars is much cheaper. Returns per-op results, "
            "the new `etag`, the touched bar ranges and an alphaTex preview of them."
        ),
    )
    def apply_score_ops(
        project_id: str,
        ops: Annotated[list[dict], Field(min_length=1, max_length=500)],
        expected_etag: Annotated[
            Optional[str], Field(description="etag of the version you read (required if the project has a score).")
        ] = None,
    ) -> str:
        with _call("apply_score_ops", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            stored = score_store.load(p)
            _check_etag(p, stored, expected_etag)
            meta = {"title": p.title} if stored is None else None
            result = score_engine.apply_summary(
                stored.raw if stored else None, ops, meta=meta, preview_chars=WRITE_PREVIEW_CHARS
            )
            n = len(ops)
            etag = _save_score(c, p, result["score"], stored, f"apply_score_ops: {n} operaci{'ón' if n == 1 else 'ones'}")
            return c.json({"project_id": p.id, "etag": etag, "url": _project_url(p.id),
                           "results": result.get("results", []), **result["summary"]})

    # ── Historial ────────────────────────────────────────────────
    @server.tool(
        title="List versions",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "History of a project's score, newest first: every write (from the editor, from you "
            "or another client) leaves a version. `current` marks the version the score is at."
        ),
    )
    def list_versions(project_id: str, limit: Annotated[int, Field(ge=1, le=50)] = 20) -> str:
        with _call("list_versions") as c:
            p = _owned(c, project_id)
            stored = score_store.load(p)
            current = stored.etag if stored else None
            rows, marked = [], False
            for v in score_store.list_versions(c.repos, p)[:limit]:
                is_current = not marked and v.etag == current
                marked = marked or is_current
                row = {"id": v.id, "at": v.created_at.isoformat(timespec="seconds"), "source": v.source}
                if v.label:
                    row["label"] = v.label
                if is_current:
                    row["current"] = True
                rows.append(row)
            return c.json({"project_id": p.id, "etag": current, "versions": rows})

    @server.tool(
        title="Restore version",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Bring a project's score back to a version from list_versions. The restore is itself "
            "saved as a new version, so it can be undone too. Returns the new `etag`."
        ),
    )
    def restore_version(project_id: str, version_id: str, expected_etag: Optional[str] = None) -> str:
        with _call("restore_version", SCOPE_PROJECTS_WRITE) as c:
            p = _owned(c, project_id)
            version = c.repos.versions.get(p.id, version_id)
            if version is None:
                raise ToolError(f"Version `{version_id}` not found. Use list_versions.")
            stored = score_store.load(p)
            if expected_etag:
                _check_etag(p, stored, expected_etag)
            try:
                etag = score_store.restore(p, version, repos=c.repos, expected=stored,
                                           label=_label(c, f"Restaurada la versión del "
                                                           f"{version.created_at:%d/%m %H:%M} UTC"))
            except score_store.ScoreConflict as exc:
                raise ToolError("The score changed meanwhile. Call list_versions again and retry.") from exc
            except FileNotFoundError as exc:
                raise ToolError("That version's copy no longer exists.") from exc
            p.has_score = True
            p.updated_at = utcnow()
            c.repos.projects.update(p)
            return c.json({"project_id": p.id, "etag": etag, "restored": version.id, "url": _project_url(p.id)})

    # ── Ficheros y audio (M4) ────────────────────────────────────
    from .mcp_files import register as register_files

    register_files(server)
    return server


RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource" + MCP_PATH


def resource_metadata() -> dict:
    """Metadatos del recurso protegido (RFC 9728)."""
    base = settings.public_base_url.rstrip("/")
    return {
        "resource": base + MCP_PATH,
        "authorization_servers": [base],
        "scopes_supported": list(TOKEN_SCOPES),
        "bearer_methods_supported": ["header"],
        "resource_name": "Musix",
    }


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
        from starlette.responses import JSONResponse

        if scope["type"] == "http" and scope["path"] == RESOURCE_METADATA_PATH:
            # El SDK anunciaría solo `required_scopes` y los clientes OAuth piden lo que
            # se anuncia: sin esto nadie pediría `projects:write`.
            headers = {"Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600"}
            await JSONResponse(resource_metadata(), headers=headers)(scope, receive, send)
            return
        if scope["type"] == "http" and not self._running:
            await JSONResponse({"detail": "MCP no disponible"}, status_code=503)(scope, receive, send)
            return
        await self._app(scope, receive, send)

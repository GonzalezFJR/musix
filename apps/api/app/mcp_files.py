"""Herramientas MCP de ficheros y audio (fase M4).

  • Importar: `create_upload_link` (el usuario suelta el fichero en una página de
    Musix, o el cliente lo sube con curl) y `import_from_url`.
  • Exportar: `export_project` devuelve un enlace de descarga de vida corta.
  • Audio (permiso `audio:run`, solo roles experimentales): engines del Audio Lab
    como trabajos asíncronos (arrancar y consultar), transcripción → proyecto y
    render MP3 de una partitura.

Ningún resultado lleva binarios: los ficheros viajan por enlaces firmados
(`services/transfer.py`), porque los conectores de chat solo muestran texto.
"""

from __future__ import annotations

import json
import time
from typing import Annotated, Literal, Optional

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import Field

from .audio.engines import list_engines
from .catalog import public_sfz_catalog, resolve_sfz_path
from .config import get_settings
from .mcp_server import (
    READ_ONLY,
    WRITE,
    _call,
    _folder,
    _label,
    _owned,
    _project_url,
    _stored,
)
from .models import SCOPE_AUDIO_RUN, SCOPE_PROJECTS_READ, SCOPE_PROJECTS_WRITE, AudioJob
from .services import audio_jobs, fetch, importer, score_engine, transfer
from .storage import get_storage

settings = get_settings()

YOUTUBE_HOSTS = ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be")
# Tope del `result` de un trabajo en la respuesta (los análisis traen listas largas).
MAX_RESULT_CHARS = 6000
MAX_WAIT_SECONDS = 50
EXPORT_EXT = {"mu6": ".mu6", "gp": ".gp", "musescore": ".mscz", "midi": ".mid", "alphatex": ".atex"}

# Arranca trabajo en el servidor (y se puede repetir): no es de solo lectura.
RUN = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
# Descarga de Internet lo que indica el cliente.
FETCHES = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=True)


def _is_youtube(url: str) -> bool:
    from urllib.parse import urlsplit

    return (urlsplit(url.strip()).hostname or "").lower() in YOUTUBE_HOSTS


def _safe_name(title: str) -> str:
    return "".join(c for c in title if c.isalnum() or c in " -_.").strip()[:80] or "musix"


def _refused(exc: audio_jobs.JobRefused) -> ToolError:
    return ToolError(str(exc))


def _job_owned(c, job_id: str) -> AudioJob:
    job = c.repos.jobs.get_owned(job_id, c.user.id)
    if job is None:
        raise ToolError(f"Audio job `{job_id}` not found. Use list_audio_jobs.")
    return job


def _trimmed(result: dict) -> dict | str:
    text = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    if len(text) <= MAX_RESULT_CHARS:
        return result
    return text[:MAX_RESULT_CHARS] + "…(truncated)"


def _job_view(c, job: AudioJob, *, full: bool = True) -> dict:
    out: dict = {"job_id": job.id, "kind": job.kind, "engine": job.engine, "status": job.status,
                 "input": job.input_filename, "created_at": job.created_at.isoformat(timespec="seconds")}
    if job.kind == audio_jobs.RENDER_KIND and job.params.get("project_id"):
        out["project_id"] = job.params["project_id"]
    if job.error:
        out["error"] = job.error[:500]
    if not full:
        return out
    if job.result:
        out["result"] = _trimmed(job.result)
    outputs = []
    for o in job.outputs:
        url, expires = transfer.download_url(c.user.id, filename=o["name"], key=o["key"])
        outputs.append({"name": o["name"], "kind": o.get("kind", ""), "download_url": url, "expires_at": expires})
    if outputs:
        out["outputs"] = outputs
    if job.status in audio_jobs.ACTIVE:
        out["next"] = "Still working: call get_audio_job again with wait_seconds (up to 50)."
    elif job.status == "done" and any(o.get("kind") == "midi" for o in job.outputs):
        out["next"] = "audio_job_to_project turns the transcription (MIDI) into an editable project."
    return out


# Herramientas que exigen `audio:run`: no aparecen en el catálogo de quien no lo tiene
# (cuentas `standard`), así su cliente no carga descripciones que no puede usar.
AUDIO_TOOLS = frozenset({
    "list_audio_engines", "start_audio_job", "get_audio_job", "list_audio_jobs",
    "audio_job_to_project", "list_render_instruments", "render_audio",
})


def register(server: MCPServer) -> None:
    # ── Importar ─────────────────────────────────────────────────
    @server.tool(
        title="Create upload link",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Get a one-time link to bring a file into Musix, since files cannot be sent through "
            "this chat. kind `score`: a GP/GPX/MusicXML/MuseScore/Capella/MIDI/alphaTex/.mu6 "
            "file becomes a new project. kind `audio` (needs `audio:run`): an audio file "
            "(mp3, wav, flac…) is queued for the given audio `engine` (see list_audio_engines; "
            "e.g. `basic-pitch` to transcribe to MIDI). Give the user `page_url` (they open it "
            "and drop the file) or, if you can run shell commands, upload it yourself with "
            "`curl_example`. Then call get_upload with `upload_id`. Links expire in "
            f"{settings.transfer_link_minutes} minutes."
        ),
    )
    def create_upload_link(
        kind: Literal["score", "audio"],
        title: Annotated[str, Field(max_length=200, description="Project title (score); default: from the file.")] = "",
        folder_id: Annotated[Optional[str], Field(description="Folder for the new project (score).")] = None,
        engine: Annotated[str, Field(description="Audio engine id (audio), e.g. basic-pitch.")] = "",
        params: Annotated[Optional[dict], Field(description="Engine parameters (audio), see list_audio_engines.")] = None,
    ) -> str:
        scope = SCOPE_AUDIO_RUN if kind == "audio" else SCOPE_PROJECTS_WRITE
        with _call("create_upload_link", scope) as c:
            if kind == "audio":
                if not engine:
                    raise ToolError("`engine` is required for audio uploads (see list_audio_engines).")
                try:
                    audio_jobs.engine_for(engine, params)
                    audio_jobs.check_quota(c.repos, c.user.id)
                except audio_jobs.JobRefused as exc:
                    raise _refused(exc) from exc
                args = {"engine": engine, "params": params or {}}
                accepts = sorted(audio_jobs.AUDIO_EXTS)
            else:
                args = {"title": title.strip(), "folder_id": _folder(c, folder_id)}
                accepts = sorted(importer.SCORE_EXTS)
            link = transfer.create_upload(c.user.id, kind, args)
            example = "song.mp3" if kind == "audio" else "song.gp"
            return c.json({
                "upload_id": link["upload_id"],
                "page_url": link["page_url"],
                "upload_url": link["upload_url"],
                "curl_example": f'curl -F "file=@{example}" "{link["upload_url"]}"',
                "expires_at": link["expires_at"],
                "accepts": accepts,
                "max_mb": 25 if kind == "audio" else 20,
                "next": "Ask the user to open page_url and drop the file there, then call get_upload.",
            })

    @server.tool(
        title="Get upload",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Status of a link from create_upload_link: `pending` (nothing received yet; `error` "
            "tells why the last attempt failed), `done` with the new project (score) or audio "
            "job (audio), or `expired`."
        ),
    )
    def get_upload(upload_id: str) -> str:
        with _call("get_upload", SCOPE_PROJECTS_READ) as c:
            state = transfer.upload_status(c.user.id, upload_id)
            if state is None:
                raise ToolError(f"Upload `{upload_id}` not found.")
            out = {"upload_id": upload_id, **{k: v for k, v in state.items() if k != "purpose"},
                   "kind": state.get("purpose")}
            result = state.get("result") or {}
            if result.get("job_id"):
                job = c.repos.jobs.get_owned(result["job_id"], c.user.id)
                if job is not None:
                    out["job"] = _job_view(c, job, full=False)
            return c.json(out)

    @server.tool(
        title="Import score from URL",
        annotations=FETCHES,
        structured_output=False,
        description=(
            "Download a score file from a public https URL and create a project from it (same "
            "formats as create_upload_link kind `score`; the URL path or the server must give "
            "the file extension). For audio URLs use start_audio_job. Returns the project id, "
            "its `etag` and the editor link."
        ),
    )
    def import_from_url(
        url: Annotated[str, Field(max_length=2000)],
        title: Annotated[str, Field(max_length=200)] = "",
        folder_id: Optional[str] = None,
    ) -> str:
        with _call("import_from_url", SCOPE_PROJECTS_WRITE) as c:
            folder = _folder(c, folder_id)
            if _is_youtube(url):
                raise ToolError("That is a YouTube link: use start_audio_job with youtube_url to transcribe it.")
            try:
                data, filename = fetch.fetch(url, settings.fetch_max_mb * 1024 * 1024)
                project = importer.create_project(c.repos, c.user.id, filename, data, title=title.strip(),
                                                  folder_id=folder, label=_label(c, f"Importado de {filename}"))
            except (fetch.FetchError, importer.ImportFailed) as exc:
                raise ToolError(str(exc)) from exc
            stored = _stored(project)
            overview = score_engine.overview(stored.raw)
            return c.json({"project_id": project.id, "title": project.title, "etag": stored.etag,
                           "url": _project_url(project.id), "bars": overview.get("bars"),
                           "tracks": [t.get("name") for t in overview.get("tracks", [])]})

    # ── Exportar ─────────────────────────────────────────────────
    @server.tool(
        title="Export project",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Link to download a project's score as a file: `gp` (Guitar Pro 7+), `musescore` "
            "(.mscz), `midi`, `alphatex` (text) or `mu6` (Musix's own format, lossless). The "
            "file is generated when the link is opened, from the score at that moment. Give the "
            f"link to the user; it expires in {settings.transfer_link_minutes} minutes. For an "
            "MP3 use render_audio."
        ),
    )
    def export_project(
        project_id: str,
        format: Literal["gp", "musescore", "midi", "alphatex", "mu6"] = "gp",
    ) -> str:
        with _call("export_project", SCOPE_PROJECTS_READ) as c:
            p = _owned(c, project_id)
            _stored(p)
            filename = _safe_name(p.title) + EXPORT_EXT[format]
            url, expires = transfer.download_url(c.user.id, filename=filename, project_id=p.id, fmt=format)
            return c.json({"project_id": p.id, "format": format, "filename": filename,
                           "download_url": url, "expires_at": expires})

    # ── Audio ────────────────────────────────────────────────────
    @server.tool(
        title="List audio engines",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Audio engines installed on the server, by kind: `transcription` (audio → MIDI, "
            "then audio_job_to_project), `analysis` (tempo, key, beats…) and `separation` "
            "(stems). Each lists its optional `params`. Needs `audio:run`."
        ),
    )
    def list_audio_engines() -> str:
        with _call("list_audio_engines", SCOPE_AUDIO_RUN) as c:
            engines = list_engines()
            available = [{"id": e["id"], "kind": e["kind"], "label": e["label"], "params": e["params_schema"]}
                         for e in engines if e["available"]]
            missing = [e["id"] for e in engines if not e["available"]]
            return c.json({"engines": available, "not_installed": missing,
                           "limits": {"active_jobs": settings.audio_jobs_active,
                                      "jobs_per_day": settings.audio_jobs_per_day}})

    @server.tool(
        title="Start audio job",
        annotations=FETCHES,
        structured_output=False,
        description=(
            "Run an audio engine (list_audio_engines) on: a YouTube link (`youtube_url`), a public "
            "https audio file (`audio_url`), or the audio of an earlier job (`from_job_id`, to try "
            "another engine without uploading again). For a file the user has, use "
            "create_upload_link kind `audio` instead. Jobs run in the background: poll "
            "get_audio_job. Needs `audio:run`."
        ),
    )
    def start_audio_job(
        engine: str,
        youtube_url: Annotated[Optional[str], Field(max_length=500)] = None,
        audio_url: Annotated[Optional[str], Field(max_length=2000)] = None,
        from_job_id: Optional[str] = None,
        params: Optional[dict] = None,
    ) -> str:
        with _call("start_audio_job", SCOPE_AUDIO_RUN) as c:
            sources = [s for s in (youtube_url, audio_url, from_job_id) if s]
            if len(sources) != 1:
                raise ToolError("Give exactly one source: youtube_url, audio_url or from_job_id.")
            try:
                if youtube_url:
                    from .routers.audio import _youtube_url

                    try:
                        url = _youtube_url(youtube_url)
                    except Exception as exc:  # HTTPException del router
                        raise ToolError("Only https YouTube links are accepted in youtube_url.") from exc
                    job = audio_jobs.from_youtube(c.repos, c.user.id, engine, url, params)
                elif audio_url:
                    if _is_youtube(audio_url):
                        raise ToolError("That is a YouTube link: pass it as youtube_url.")
                    audio_jobs.engine_for(engine, params)
                    audio_jobs.check_quota(c.repos, c.user.id)
                    data, filename = fetch.fetch(audio_url, settings.fetch_max_mb * 1024 * 1024)
                    job = audio_jobs.from_file(c.repos, c.user.id, engine, filename, data, params)
                else:
                    job = audio_jobs.from_job(c.repos, c.user.id, engine, _job_owned(c, from_job_id), params)
            except audio_jobs.JobRefused as exc:
                raise _refused(exc) from exc
            except fetch.FetchError as exc:
                raise ToolError(str(exc)) from exc
            return c.json(_job_view(c, job))

    @server.tool(
        title="Get audio job",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Status and results of an audio job (queued → running → done | error). `wait_seconds` "
            "(up to 50) waits for it to finish before answering, instead of polling in a loop. "
            "Finished jobs list their output files with download links (valid "
            f"{settings.transfer_link_minutes} minutes)."
        ),
    )
    def get_audio_job(
        job_id: str,
        wait_seconds: Annotated[int, Field(ge=0, le=MAX_WAIT_SECONDS)] = 0,
    ) -> str:
        with _call("get_audio_job", SCOPE_AUDIO_RUN) as c:
            job = _job_owned(c, job_id)
            deadline = time.monotonic() + wait_seconds
            while job.status in audio_jobs.ACTIVE and time.monotonic() < deadline:
                time.sleep(min(2.0, max(0.0, deadline - time.monotonic())))
                job = _job_owned(c, job_id)
            return c.json(_job_view(c, job))

    @server.tool(
        title="List audio jobs",
        annotations=READ_ONLY,
        structured_output=False,
        description="The user's audio jobs (Audio Lab and MP3 renders), newest first, without results.",
    )
    def list_audio_jobs(limit: Annotated[int, Field(ge=1, le=50)] = 20) -> str:
        with _call("list_audio_jobs", SCOPE_AUDIO_RUN) as c:
            jobs, _ = c.repos.jobs.list_for_owner(c.user.id, limit=limit)
            return c.json({"jobs": [_job_view(c, j, full=False) for j in jobs]})

    @server.tool(
        title="Audio job to project",
        annotations=WRITE,
        structured_output=False,
        description=(
            "Turn a finished transcription job (its MIDI output) into a new editable project. "
            "Needs `audio:run` and `projects:write`. Returns the project id, `etag` and editor link."
        ),
    )
    def audio_job_to_project(
        job_id: str,
        title: Annotated[str, Field(max_length=200)] = "",
        folder_id: Optional[str] = None,
    ) -> str:
        with _call("audio_job_to_project", SCOPE_AUDIO_RUN) as c:
            c.require(SCOPE_PROJECTS_WRITE)
            folder = _folder(c, folder_id)
            job = _job_owned(c, job_id)
            if job.status != "done":
                raise ToolError(f"The job is `{job.status}`, not done yet: use get_audio_job with wait_seconds.")
            midi = next((o for o in job.outputs if o.get("kind") == "midi"
                         or o["name"].lower().endswith((".mid", ".midi"))), None)
            if midi is None:
                raise ToolError("That job has no MIDI output (only transcription engines produce one).")
            try:
                data = get_storage().get(midi["key"])
            except FileNotFoundError as exc:
                raise ToolError("The job's MIDI no longer exists.") from exc
            name = title.strip() or f"Transcripción · {job.input_filename or job.engine}"[:200]
            try:
                project = importer.create_project(
                    c.repos, c.user.id, f"{_safe_name(name)}.mid", data, title=name, folder_id=folder,
                    label=_label(c, f"Transcripción ({job.engine}) de {job.input_filename}"[:200]))
            except importer.ImportFailed as exc:
                raise ToolError(str(exc)) from exc
            stored = _stored(project)
            overview = score_engine.overview(stored.raw)
            return c.json({"project_id": project.id, "title": project.title, "etag": stored.etag,
                           "url": _project_url(project.id), "bars": overview.get("bars"),
                           "tracks": [t.get("name") for t in overview.get("tracks", [])]})

    @server.tool(
        title="List render instruments",
        annotations=READ_ONLY,
        structured_output=False,
        description=(
            "Sampled (SFZ) instruments render_audio can use per track instead of General MIDI. "
            "Filter with `query` (name or family)."
        ),
    )
    def list_render_instruments(
        query: Annotated[str, Field(max_length=100)] = "",
        limit: Annotated[int, Field(ge=1, le=200)] = 60,
    ) -> str:
        with _call("list_render_instruments", SCOPE_AUDIO_RUN) as c:
            needle = query.strip().lower()
            items = [{"id": it["id"], "name": it["name"], "family": it.get("family", "")}
                     for it in public_sfz_catalog()
                     if not needle or needle in it["name"].lower() or needle in it.get("family", "").lower()]
            return c.json({"total": len(items), "instruments": items[:limit]})

    @server.tool(
        title="Render audio",
        annotations=RUN,
        structured_output=False,
        description=(
            "Render a project's score to MP3 on the server (General MIDI sounds, or a sampled "
            "SFZ instrument per track via `instruments`). Runs in the background from the score "
            "as it is now: poll get_audio_job (with wait_seconds) for the download link. "
            "Needs `audio:run`."
        ),
    )
    def render_audio(
        project_id: str,
        tracks: Annotated[
            Optional[list[int]], Field(description="Track indices to include (default: all).")
        ] = None,
        bitrate: Literal["128k", "192k", "256k", "320k"] = "192k",
        instruments: Annotated[
            Optional[dict[str, str]],
            Field(description='Optional SFZ instrument per track index, ids from list_render_instruments, '
                              'e.g. {"0": "builtin-saw"}. Other tracks use General MIDI.'),
        ] = None,
    ) -> str:
        with _call("render_audio", SCOPE_AUDIO_RUN) as c:
            p = _owned(c, project_id)
            stored = _stored(p)
            for v in (instruments or {}).values():
                if resolve_sfz_path(v) is None:
                    raise ToolError(f"Unknown instrument `{v}`: use list_render_instruments.")
            specs = {str(k): {"engine": "sfz", "id": v} for k, v in (instruments or {}).items()}
            try:
                job = audio_jobs.render(c.repos, c.user.id, p, stored.raw, tracks=tracks, bitrate=bitrate,
                                        instruments=specs)
            except audio_jobs.JobRefused as exc:
                raise _refused(exc) from exc
            out = _job_view(c, job)
            out["etag"] = stored.etag
            return c.json(out)




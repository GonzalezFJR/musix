"""Crear trabajos de audio con cuotas (M4): Audio Lab (análisis, separación,
transcripción) y render MP3 de una partitura.

Lo comparten la API REST del Audio Lab, los enlaces de subida y el MCP. Los
trabajos los ejecuta el `audio-worker` (`audio/runner.py`); aquí solo se validan,
se guarda su entrada en el almacenamiento y se encolan.
"""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from typing import Optional

from ..audio.engines import engine_ids, get_engine
from ..config import get_settings
from ..models import AudioJob, Project, utcnow
from ..storage import audio_input_key, get_storage
from .render import ALLOWED_BITRATES

AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".aiff", ".wma"}
RENDER_KIND = "render"
RENDER_ENGINE = "render-mp3"
ACTIVE = ("queued", "running")


class JobRefused(ValueError):
    """No se puede crear el trabajo (mensaje legible); `quota` si es por cuota."""

    def __init__(self, message: str, *, quota: bool = False) -> None:
        super().__init__(message)
        self.quota = quota


def check_quota(repos, user_id: str) -> None:
    settings = get_settings()
    jobs, _ = repos.jobs.list_for_owner(user_id, limit=100)  # recientes primero
    active = sum(1 for j in jobs if j.status in ACTIVE)
    if active >= settings.audio_jobs_active:
        raise JobRefused(
            f"Ya tienes {active} trabajos de audio en marcha (máximo {settings.audio_jobs_active}). "
            "Espera a que terminen.", quota=True)
    since = utcnow() - timedelta(days=1)
    recent = sum(1 for j in jobs if j.created_at >= since)
    if recent >= settings.audio_jobs_per_day:
        raise JobRefused(
            f"Has llegado al máximo de {settings.audio_jobs_per_day} trabajos de audio en 24 horas.",
            quota=True)


def engine_for(engine_id: str, params: Optional[dict] = None):
    engine = get_engine(engine_id)
    if engine is None:
        raise JobRefused(f"Engine desconocido: {engine_id}. Opciones: {', '.join(engine_ids())}")
    if not engine.available():
        raise JobRefused(f"El engine '{engine_id}' no está instalado en este servidor.")
    if params is not None and not isinstance(params, dict):
        raise JobRefused("params debe ser un objeto")
    return engine


def audio_ext(filename: str) -> str:
    ext = Path(filename or "").suffix.lower()
    if ext not in AUDIO_EXTS:
        raise JobRefused(f"Formato de audio no soportado: {ext or '(sin extensión)'}. "
                         f"Admitidos: {', '.join(sorted(AUDIO_EXTS))}")
    return ext


def _new(repos, user_id: str, engine_id: str, params: Optional[dict]) -> AudioJob:
    engine = engine_for(engine_id, params)
    check_quota(repos, user_id)
    return AudioJob(owner_id=user_id, kind=engine.kind, engine=engine.id, params=params or {})


def from_file(repos, user_id: str, engine_id: str, filename: str, data: bytes,
              params: Optional[dict] = None) -> AudioJob:
    ext = audio_ext(filename)
    if not data:
        raise JobRefused("El audio está vacío")
    job = _new(repos, user_id, engine_id, params)
    key = audio_input_key(user_id, job.id, ext)
    get_storage().put(key, data)
    job.source_kind, job.source_ref, job.input_filename = "upload", key, Path(filename).name or f"input{ext}"
    return repos.jobs.create(job)


def from_youtube(repos, user_id: str, engine_id: str, url: str, params: Optional[dict] = None) -> AudioJob:
    job = _new(repos, user_id, engine_id, params)
    job.source_kind, job.source_ref, job.input_filename = "youtube", url, url
    return repos.jobs.create(job)


def from_job(repos, user_id: str, engine_id: str, source: AudioJob, params: Optional[dict] = None) -> AudioJob:
    """Otro engine sobre el mismo audio de un trabajo anterior (sin volver a subirlo)."""
    if source.kind == RENDER_KIND:
        raise JobRefused("Ese trabajo es un render: usa su MP3 descargándolo, no como entrada.")
    if source.source_kind == "youtube":
        return from_youtube(repos, user_id, engine_id, source.source_ref, params)
    try:
        data = get_storage().get(source.source_ref)
    except FileNotFoundError as exc:
        raise JobRefused("El audio de ese trabajo ya no existe") from exc
    return from_file(repos, user_id, engine_id, source.input_filename or source.source_ref, data, params)


MIDI_BUNDLE = "midis"  # source_kind del render pedido desde la web
MAX_RENDER_TRACKS = 32


def render_midis(repos, user_id: str, title: str, midis: list[bytes], specs: list[dict], *,
                 bitrate: str = "192k", gain: float = 0.7) -> AudioJob:
    """Render MP3 desde la web: el navegador manda un MIDI por pista con su mezcla
    (lo que el usuario oye, aunque no haya guardado) y el worker lo renderiza."""
    import io
    import zipfile

    if bitrate not in ALLOWED_BITRATES:
        raise JobRefused(f"Bitrate no soportado: {bitrate}")
    if not midis:
        raise JobRefused("No se recibió ningún MIDI.")
    if len(midis) > MAX_RENDER_TRACKS:
        raise JobRefused(f"Demasiadas pistas (máximo {MAX_RENDER_TRACKS}).")
    specs = [s if isinstance(s, dict) else {"engine": "sf2"} for s in specs][: len(midis)]
    specs += [{"engine": "sf2"}] * (len(midis) - len(specs))
    check_quota(repos, user_id)
    title = (title or "musix").strip()[:120] or "musix"
    job = AudioJob(owner_id=user_id, kind=RENDER_KIND, engine=RENDER_ENGINE,
                   params={"title": title, "bitrate": bitrate, "gain": gain, "specs": specs})
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for i, data in enumerate(midis):
            zf.writestr(f"t{i}.mid", data)
    key = audio_input_key(user_id, job.id, ".zip")
    get_storage().put(key, buf.getvalue())
    job.source_kind, job.source_ref, job.input_filename = MIDI_BUNDLE, key, f"{title}.zip"
    return repos.jobs.create(job)


def render(repos, user_id: str, project: Project, raw_score: bytes, *, tracks: Optional[list[int]] = None,
           bitrate: str = "192k", instruments: Optional[dict] = None) -> AudioJob:
    """Render MP3 de la partitura TAL COMO ESTÁ AHORA (se guarda una copia como
    entrada: si el usuario sigue editando, el MP3 sale de esta versión)."""
    if bitrate not in ALLOWED_BITRATES:
        raise JobRefused(f"Bitrate no soportado: {bitrate}. Opciones: {', '.join(sorted(ALLOWED_BITRATES))}")
    check_quota(repos, user_id)
    job = AudioJob(owner_id=user_id, kind=RENDER_KIND, engine=RENDER_ENGINE,
                   params={"project_id": project.id, "title": project.title, "tracks": tracks or [],
                           "bitrate": bitrate, "instruments": instruments or {}})
    key = audio_input_key(user_id, job.id, ".mu6")
    get_storage().put(key, raw_score)
    job.source_kind, job.source_ref, job.input_filename = "score", key, f"{project.title}.mu6"
    return repos.jobs.create(job)

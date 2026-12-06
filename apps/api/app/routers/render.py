"""Render MP3 pedido desde la web: el navegador genera un MIDI por pista con
AlphaTab (con su mezcla, y aunque haya cambios sin guardar) y los manda junto al
mapa de instrumentos. Se encola como trabajo `render` del audio-worker: la API no
se queda ocupada mientras FluidSynth/sfizz y ffmpeg trabajan. La web consulta el
trabajo en `/api/audio/jobs/{id}` y descarga el MP3 de sus salidas."""

import json

from fastapi import APIRouter, Form, HTTPException, UploadFile, status

from ..deps import ExperimentalUser, Repos
from ..schemas import AudioJobRead
from ..services import audio_jobs
from ..services.limits import read_capped_sync
from .audio import _to_read

router = APIRouter(prefix="/api/render", tags=["render"])

MAX_MIDI_BYTES = 8 * 1024 * 1024


@router.post("/jobs", response_model=AudioJobRead, status_code=status.HTTP_202_ACCEPTED)
def create_render_job(
    user: ExperimentalUser,
    repos: Repos,
    midi: list[UploadFile],
    instruments: str = Form("[]"),
    bitrate: str = Form("192k"),
    gain: float = Form(0.7),
    filename: str = Form("musix"),
) -> AudioJobRead:
    try:
        specs = json.loads(instruments)
        assert isinstance(specs, list)
    except Exception:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Mapa de instrumentos inválido.")
    if len(midi) > audio_jobs.MAX_RENDER_TRACKS:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Demasiadas pistas.")
    midis = [read_capped_sync(f.file, MAX_MIDI_BYTES, "Un MIDI") for f in midi]
    try:
        job = audio_jobs.render_midis(repos, user.id, filename, midis, specs, bitrate=bitrate, gain=gain)
    except audio_jobs.JobRefused as exc:
        raise HTTPException(429 if exc.quota else 400, str(exc)) from exc
    return _to_read(job)

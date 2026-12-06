"""Render de audio síncrono para la web: recibe un MIDI por pista (generado en el
navegador con AlphaTab) y un mapa de instrumentos, y devuelve el MP3. El pipeline
vive en `services/render.py` (lo comparte el trabajo `render` del worker)."""

import json

from fastapi import APIRouter, Form, HTTPException, Response, UploadFile, status

from ..deps import ExperimentalUser
from ..services.limits import read_capped_sync
from ..services.render import ALLOWED_BITRATES, RenderError, render_mp3

router = APIRouter(prefix="/api/render", tags=["render"])

MAX_MIDI_BYTES = 8 * 1024 * 1024
MAX_TRACKS = 32


def _latin1_safe(s: str) -> str:
    """Las cabeceras HTTP solo admiten latin-1. Normaliza la puntuación Unicode
    habitual (guiones largos, comillas tipográficas) y sustituye lo que no encaje."""
    repl = {"—": "-", "–": "-", "‘": "'", "’": "'", "“": '"', "”": '"'}
    for k, v in repl.items():
        s = s.replace(k, v)
    return s.encode("latin-1", "replace").decode("latin-1")


def safe_filename(name: str, default: str = "musix") -> str:
    return "".join(c for c in name if c.isalnum() or c in " -_").strip() or default


@router.post("/mp3")
def render_mp3_endpoint(
    user: ExperimentalUser,
    midi: list[UploadFile],
    instruments: str = Form("[]"),
    bitrate: str = Form("192k"),
    gain: float = Form(0.7),
    filename: str = Form("musix"),
) -> Response:
    if bitrate not in ALLOWED_BITRATES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Bitrate no soportado: {bitrate}")
    if not midi:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "No se recibió ningún MIDI.")
    if len(midi) > MAX_TRACKS:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Demasiadas pistas.")
    try:
        specs = json.loads(instruments)
        assert isinstance(specs, list)
    except Exception:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Mapa de instrumentos inválido.")
    # Si faltan specs, las pistas restantes usan SF2 por defecto.
    while len(specs) < len(midi):
        specs.append({"engine": "sf2"})

    tracks = [(read_capped_sync(f.file, MAX_MIDI_BYTES, "Un MIDI"), spec) for f, spec in zip(midi, specs)]
    try:
        audio, attributions = render_mp3(tracks, bitrate=bitrate, gain=gain)
    except RenderError as exc:
        raise HTTPException(exc.status, str(exc)) from exc

    headers = {"Content-Disposition": f'attachment; filename="{safe_filename(filename)}.mp3"'}
    if attributions:
        headers["X-Musix-Attributions"] = _latin1_safe(" | ".join(attributions))
    return Response(content=audio, media_type="audio/mpeg", headers=headers)

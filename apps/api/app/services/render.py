"""Render de audio: un MIDI por pista → WAV por pista (FluidSynth para SF2, sfizz
para SFZ) → mezcla y MP3 con ffmpeg.

Lo usan el endpoint síncrono de la web (`POST /api/render/mp3`, que manda los MIDI
generados en el navegador) y los trabajos `render` del worker (MCP), que generan
los MIDI en el servidor con el sidecar.

La mezcla (volumen/pan por pista) ya viene dentro de cada MIDI vía los
controladores que genera AlphaTab; aquí solo se suman las pistas y se normaliza.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from ..catalog import attribution_for, resolve_sfz_path, soundfont_path

ALLOWED_BITRATES = {"96k", "128k", "160k", "192k", "256k", "320k"}
RENDER_TIMEOUT = 240
SAMPLE_RATE = 44100
LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11"


class RenderError(RuntimeError):
    """Fallo del render con un código HTTP orientativo y un mensaje legible."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _require(tool: str) -> str:
    path = shutil.which(tool)
    if not path:
        raise RenderError(503, f"Falta '{tool}' en el servidor de render.")
    return path


def _run(cmd: list[str], what: str, timeout: int) -> None:
    try:
        subprocess.run(cmd, check=True, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise RenderError(504, f"{what}: tardó demasiado.") from exc
    except subprocess.CalledProcessError as exc:
        raise RenderError(500, f"{what} falló: {exc.stderr.decode('utf-8', 'ignore')[:300]}") from exc


def render_mp3(
    tracks: list[tuple[bytes, dict]],
    *,
    bitrate: str = "192k",
    gain: float = 0.7,
    timeout: int = RENDER_TIMEOUT,
) -> tuple[bytes, list[str]]:
    """`tracks`: [(midi, spec)] con spec {"engine": "sf2"|"sfz", "id"?, "soundfont"?}.
    Devuelve (mp3, atribuciones de las librerías SFZ usadas)."""
    if bitrate not in ALLOWED_BITRATES:
        raise RenderError(422, f"Bitrate no soportado: {bitrate}")
    gain = max(0.1, min(2.0, gain))
    fluidsynth = _require("fluidsynth")
    ffmpeg = _require("ffmpeg")
    sfizz = shutil.which("sfizz_render")

    tmp = Path(tempfile.mkdtemp(prefix="musix-render-"))
    attributions: list[str] = []
    try:
        wavs: list[Path] = []
        for i, (data, spec) in enumerate(tracks):
            if not data:
                continue
            spec = spec or {}
            mid = tmp / f"{i}.mid"
            wav = tmp / f"{i}.wav"
            mid.write_bytes(data)
            if spec.get("engine", "sf2") == "sfz":
                if not sfizz:
                    raise RenderError(503, "Motor SFZ (sfizz) no disponible.")
                sfz_path = resolve_sfz_path(spec.get("id", ""))
                if not sfz_path:
                    raise RenderError(503, "Instrumento SFZ no encontrado.")
                _run([sfizz, "--sfz", sfz_path, "--midi", str(mid), "--wav", str(wav), "-s", str(SAMPLE_RATE)],
                     "sfizz", timeout)
                attr = attribution_for(spec.get("id", ""))
                if attr:
                    attributions.append(attr)
            else:
                sf = soundfont_path(spec.get("soundfont", soundfont_path().name))
                if not sf.is_file():
                    raise RenderError(503, "SoundFont base no disponible. Ejecuta scripts/fetch-soundbanks.sh.")
                _run([fluidsynth, "-ni", "-g", str(gain), "-r", str(SAMPLE_RATE), "-F", str(wav), str(sf), str(mid)],
                     "FluidSynth", timeout)
            if wav.is_file() and wav.stat().st_size > 0:
                wavs.append(wav)

        if not wavs:
            raise RenderError(500, "No se generó audio.")

        mp3 = tmp / "out.mp3"
        cmd = [ffmpeg, "-y"]
        for w in wavs:
            cmd += ["-i", str(w)]
        if len(wavs) == 1:
            cmd += ["-af", LOUDNORM]
        else:
            cmd += ["-filter_complex", f"amix=inputs={len(wavs)}:normalize=0,{LOUDNORM}"]
        attributions = list(dict.fromkeys(attributions))
        comment = "Musix"
        if attributions:
            comment = "Musix — Créditos: " + "; ".join(attributions)
        cmd += ["-metadata", f"comment={comment}", "-codec:a", "libmp3lame", "-b:a", bitrate, str(mp3)]
        _run(cmd, "ffmpeg", timeout)
        return mp3.read_bytes(), attributions
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

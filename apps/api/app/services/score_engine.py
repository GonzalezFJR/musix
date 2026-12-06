"""Wrapper del sidecar score-engine (Node + AlphaTab).

AlphaTab (JS) es la fuente de verdad para crear/validar/editar el `.mu6`. Aquí lo
invocamos como subprocess (un proceso por operación, sin estado): le pasamos un
objeto JSON por stdin y recibimos un objeto JSON por stdout.

El `.mu6` es el JSON de AlphaTab (objeto). La "IR" es la vista plana y estable
pensada para el LLM (ver docs/SCORE-API.md).
"""

from __future__ import annotations

import base64
import json
import subprocess
from functools import lru_cache
from typing import Any, Optional

from ..config import get_settings


class ScoreEngineError(RuntimeError):
    """Error de validación/edición devuelto por el sidecar (mensaje legible)."""


class ScoreEngineUnavailable(RuntimeError):
    """El sidecar no se pudo ejecutar (Node ausente, ruta inválida, timeout)."""


@lru_cache
def _entry() -> tuple[str, str]:
    s = get_settings()
    return s.node_bin, str(s.score_engine_dir / "src" / "index.mjs")


def _run(command: str, payload: dict[str, Any], *, timeout: float = 30.0) -> dict:
    return _run_bytes(command, json.dumps(payload).encode(), timeout=timeout)


def _with_raw_score(raw: bytes, extra: dict[str, Any]) -> bytes:
    """Cuerpo `{"score": <raw>, ...extra}` sin decodificar el `.mu6` en Python: una
    partitura real pesa megas y aquí solo hace falta pasársela al sidecar."""
    tail = json.dumps(extra).encode()
    return b'{"score":' + raw + (b"," + tail[1:] if extra else b"}")


def _run_bytes(command: str, body: bytes, *, timeout: float = 30.0) -> dict:
    node_bin, entry = _entry()
    try:
        proc = subprocess.run(
            [node_bin, entry, command],
            input=body,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
        )
    except FileNotFoundError as exc:
        raise ScoreEngineUnavailable(f"No se encontró Node ('{node_bin}')") from exc
    except subprocess.TimeoutExpired as exc:
        raise ScoreEngineUnavailable("El sidecar score-engine excedió el tiempo límite") from exc

    if proc.returncode != 0 and not proc.stdout:
        raise ScoreEngineUnavailable(
            f"score-engine falló (code {proc.returncode}): {proc.stderr.decode(errors='replace')[:500]}"
        )
    try:
        data = json.loads(proc.stdout.decode())
    except (ValueError, UnicodeDecodeError) as exc:
        raise ScoreEngineUnavailable(
            f"Salida no-JSON del sidecar: {proc.stdout[:300]!r} / {proc.stderr.decode(errors='replace')[:300]}"
        ) from exc

    if not data.get("ok"):
        raise ScoreEngineError(data.get("error") or "Error desconocido en score-engine")
    return data


# ── API de alto nivel ────────────────────────────────────────────
def new_score(meta: Optional[dict] = None) -> dict:
    """Crea una partitura mínima válida. Devuelve {score, ir}."""
    return _run("new", {"meta": meta or {}})


def validate(score: dict) -> dict:
    """Valida/normaliza un `.mu6`. Devuelve {score (normalizado), ir} o lanza ScoreEngineError."""
    return _run("validate", {"score": score})


def to_ir(score: dict) -> dict:
    """Convierte un `.mu6` a la IR (vista de lectura). Devuelve {ir}."""
    return _run("to-ir", {"score": score})


def apply(score: Optional[dict], ops: list[dict], meta: Optional[dict] = None) -> dict:
    """Aplica operaciones de mutación. Si score es None, parte de una nueva.
    Devuelve {results, score, ir}."""
    payload: dict[str, Any] = {"ops": ops}
    if score is not None:
        payload["score"] = score
    if meta:
        payload["meta"] = meta
    return _run("apply", payload)


def overview(raw: bytes) -> dict:
    """Resumen de un `.mu6` (bytes tal cual están guardados): metadatos, pistas, nº de
    compases, cambios de compás/tempo/armadura, secciones y repeticiones."""
    return _run_bytes("overview", _with_raw_score(raw, {}))["overview"]


def read_bars(
    raw: bytes,
    *,
    track: int,
    from_bar: int,
    to_bar: Optional[int] = None,
    fmt: str = "alphatex",
    max_chars: int = 20000,
    strings_from_top: bool = False,
) -> dict:
    """Un rango de compases de una pista, en alphaTex (compacto) o IR. Si no cabe en
    `max_chars`, el sidecar acorta el rango y lo indica (`truncated`, `nextFrom`).
    `strings_from_top`: en la IR, cuerda 1 = la más aguda (como en alphaTex)."""
    extra: dict[str, Any] = {"track": track, "from": from_bar, "format": fmt, "maxChars": max_chars,
                             "stringsFromTop": strings_from_top}
    if to_bar is not None:
        extra["to"] = to_bar
    data = _run_bytes("read", _with_raw_score(raw, extra))
    data.pop("ok", None)
    return data


def apply_summary(
    raw: Optional[bytes],
    ops: list[dict],
    *,
    meta: Optional[dict] = None,
    strings_from_top: bool = True,
    preview_chars: int = 6000,
) -> dict:
    """Como `apply`, pero sin la IR entera: devuelve {results, score, summary} con qué
    compases tocó el lote y un extracto en alphaTex de lo afectado (pensado para el
    MCP). Sin `raw`, parte de una partitura nueva."""
    extra: dict[str, Any] = {"ops": ops, "view": "summary", "stringsFromTop": strings_from_top,
                             "previewChars": preview_chars}
    if meta:
        extra["meta"] = meta
    body = _with_raw_score(raw, extra) if raw is not None else json.dumps(extra).encode()
    return _run_bytes("apply", body)


def write_bars(raw: bytes, *, track: int, from_bar: int, to_bar: Optional[int], alphatex: str) -> dict:
    """Reescribe un rango de compases de una pista desde alphaTex (merge a tres bandas:
    solo cambia lo que difiere de lo que devolvería read_bars). Devuelve {score, summary}."""
    extra: dict[str, Any] = {"track": track, "from": from_bar, "alphatex": alphatex}
    if to_bar is not None:
        extra["to"] = to_bar
    return _run_bytes("write", _with_raw_score(raw, extra), timeout=60.0)


def import_file(data: bytes) -> dict:
    """Lee un fichero de partitura (GP3-8, GPX, MusicXML, Capella, MuseScore, alphaTex)
    con AlphaTab. Devuelve {score, summary: {title, artist, bars, tracks}}."""
    body = b'{"data":"' + base64.b64encode(data) + b'"}'
    return _run_bytes("import", body, timeout=60.0)


EXPORT_FORMATS = ("gp", "musescore", "midi", "alphatex")


def export(raw: bytes, fmt: str) -> tuple[bytes, str, str]:
    """Exporta un `.mu6` a otro formato. Devuelve (bytes, extensión, mime)."""
    data = _run_bytes("export", _with_raw_score(raw, {"format": fmt}), timeout=60.0)
    return base64.b64decode(data["data"]), data["ext"], data["mime"]


def track_midis(raw: bytes, tracks: Optional[list[int]] = None) -> list[dict]:
    """Un MIDI por pista (con su volumen y balance) para el render a MP3.
    Devuelve [{track, name, data: bytes}]."""
    extra: dict[str, Any] = {"tracks": tracks} if tracks else {}
    data = _run_bytes("midi-tracks", _with_raw_score(raw, extra), timeout=60.0)
    return [{**t, "data": base64.b64decode(t["data"])} for t in data["tracks"]]


def available() -> bool:
    """True si el sidecar responde (para /api/score/health y diagnósticos)."""
    try:
        _run("ops", {})
        return True
    except (ScoreEngineError, ScoreEngineUnavailable):
        return False

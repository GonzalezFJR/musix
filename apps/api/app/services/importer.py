"""Convertir un fichero de partitura en un proyecto Musix, en el servidor (M4).

La web importa en el navegador (AlphaTab); esto es lo mismo sin navegador, para
los enlaces de subida, la importación por URL del MCP y el MIDI del Audio Lab:

  • GP3-8, GPX, MusicXML, Capella, MuseScore y alphaTex → AlphaTab en el sidecar.
  • MIDI → cuantización propia (`midi_convert`) + sidecar.
  • `.mu6` (el formato de Musix, con o sin envoltorio) → validado por el sidecar.

El proyecto nace con su partitura guardada (versión "import" en el historial) y,
salvo `.mu6`, con el fichero original adjunto, como cuando se sube desde la web.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from ..models import Project
from ..storage import get_storage, original_key
from . import midi_convert, score_engine, score_store

ALPHATAB_EXTS = {".gp3", ".gp4", ".gp5", ".gpx", ".gp", ".xml", ".musicxml", ".mxl", ".cap", ".capx",
                 ".mscz", ".mscx", ".atex", ".alphatex", ".tex"}
MIDI_EXTS = {".mid", ".midi"}
MU6_EXTS = {".mu6", ".json"}
SCORE_EXTS = ALPHATAB_EXTS | MIDI_EXTS | MU6_EXTS


class ImportFailed(ValueError):
    """El fichero no se puede convertir (mensaje legible para el usuario)."""


def _from_mu6(data: bytes) -> tuple[dict, str, str]:
    try:
        parsed = json.loads(data)
    except ValueError as exc:
        raise ImportFailed("El .mu6 no es JSON válido") from exc
    score = parsed.get("score") if isinstance(parsed, dict) and parsed.get("format") == "musix" else parsed
    if not isinstance(score, dict):
        raise ImportFailed("El .mu6 no contiene una partitura")
    try:
        score = score_engine.validate(score)["score"]
    except score_engine.ScoreEngineError as exc:
        raise ImportFailed(f"La partitura del .mu6 no es válida: {exc}") from exc
    return score, str(score.get("title") or ""), str(score.get("artist") or "")


def convert(filename: str, data: bytes, title: str = "") -> tuple[dict, str, str]:
    """(partitura, título, artista) a partir del fichero. Lanza ImportFailed."""
    ext = Path(filename).suffix.lower()
    if ext not in SCORE_EXTS:
        raise ImportFailed(
            f"Formato no soportado: {ext or '(sin extensión)'}. Admitidos: {', '.join(sorted(SCORE_EXTS))}"
        )
    if not data:
        raise ImportFailed("El fichero está vacío")
    if ext in MU6_EXTS:
        return _from_mu6(data)
    if ext in MIDI_EXTS:
        try:
            spec = midi_convert.midi_to_score(data, title=title or Path(filename).stem)
            result = score_engine.apply(None, spec["ops"], spec["meta"])
        except score_engine.ScoreEngineError as exc:
            raise ImportFailed(f"MIDI no convertible: {exc}") from exc
        except (ValueError, KeyError, IndexError, EOFError) as exc:
            raise ImportFailed(f"MIDI no válido: {exc}") from exc
        return result["score"], spec["meta"]["title"], ""
    try:
        result = score_engine.import_file(data)
    except score_engine.ScoreEngineError as exc:
        raise ImportFailed(str(exc)) from exc
    summary = result["summary"]
    return result["score"], summary.get("title") or "", summary.get("artist") or ""


def create_project(
    repos,
    owner_id: str,
    filename: str,
    data: bytes,
    *,
    title: str = "",
    folder_id: Optional[str] = None,
    label: str = "",
) -> Project:
    """Crea el proyecto con la partitura importada. Lanza ImportFailed y deja pasar
    ScoreEngineUnavailable (el llamante decide cómo informar)."""
    score, found_title, artist = convert(filename, data, title)
    name = (title or found_title or Path(filename).stem or "Importado").strip()[:200]
    ext = Path(filename).suffix.lower()
    keep_original = ext not in MU6_EXTS
    project = repos.projects.create(
        Project(owner_id=owner_id, title=name, artist=artist[:200], folder_id=folder_id, has_score=True,
                original_filename=Path(filename).name if keep_original else None)
    )
    if keep_original:
        get_storage().put(original_key(owner_id, project.id, ext), data)
    if not score.get("title"):
        score["title"] = name
    score_store.save(project, score, repos=repos, source="import",
                     label=label or f"Importado de {Path(filename).name}", expected=None, canonical=True)
    return project

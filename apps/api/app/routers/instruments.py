"""Catálogo de instrumentos disponibles para el render (SFZ + disponibilidad SF2).

Reservado a cuentas con acceso a lo experimental (hoy, admins), igual que el
export a MP3: la selección de instrumentos solo tiene sentido para quien puede
renderizar audio en el servidor."""

from fastapi import APIRouter

from ..catalog import DEFAULT_SOUNDFONT, public_sfz_catalog, soundfont_path
from ..deps import ExperimentalUser

router = APIRouter(prefix="/api/instruments", tags=["instruments"])


@router.get("")
def list_instruments(user: ExperimentalUser) -> dict:
    return {
        "sf2_available": soundfont_path().is_file(),
        "default_soundfont": DEFAULT_SOUNDFONT,
        "sfz": public_sfz_catalog(),
    }

import json
import logging
import tempfile
from datetime import timedelta
from pathlib import Path

from fastapi import APIRouter, Form, HTTPException, Response, UploadFile, status

from ..config import get_settings
from ..deps import CurrentUser, Repos
from ..models import Project, utcnow
from ..schemas import (
    ProjectCreate,
    ProjectRead,
    ProjectSaved,
    ProjectSummary,
    ProjectUpdate,
    ScoreState,
    TrashedProject,
    VersionRead,
    VersionRestore,
)
from ..services import importer, score_engine, score_store
from ..services.limits import MB, read_capped
from ..services.ratelimit import check_score_engine_quota
from ..storage import get_storage, original_key

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects", tags=["projects"])

MAX_SCORE_FILE_BYTES = 20 * MB  # GP, MusicXML, MuseScore… (los reales pesan KB)
MAX_MIDI_BYTES = 5 * MB

# Extensiones de import soportadas (las parsea AlphaTab en el cliente).
SUPPORTED_IMPORT = {
    ".gp3",
    ".gp4",
    ".gp5",
    ".gpx",
    ".gp",
    ".xml",
    ".musicxml",
    ".cap",
    ".mscz",
    ".mscx",
}


def _musescore_meta(data: bytes, ext: str) -> tuple[str | None, str | None]:
    """Best-effort: extrae (título, compositor) de un fichero MuseScore.

    `.mscz` es un ZIP que contiene el `.mscx` (XML nativo de MuseScore); `.mscx`
    es ese XML sin comprimir. Los metadatos viven en elementos `<metaTag name=...>`.
    """
    import io
    import xml.etree.ElementTree as ET
    import zipfile

    xml_bytes: bytes | None = None
    if ext == ".mscz":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            name = next((n for n in zf.namelist() if n.endswith(".mscx")), None)
            if name:
                xml_bytes = zf.read(name)
    else:
        xml_bytes = data
    if not xml_bytes:
        return None, None

    root = ET.fromstring(xml_bytes)
    tags = {
        el.get("name"): (el.text or "").strip()
        for el in root.iter("metaTag")
    }
    return tags.get("workTitle") or None, tags.get("composer") or None


def _owned(project_id: str, user_id: str, repos) -> Project:
    project = repos.projects.get_owned(project_id, user_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Proyecto no encontrado")
    return project


def _validate_folder(folder_id: str, user_id: str, repos) -> None:
    if folder_id is not None and repos.folders.get_owned(folder_id, user_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Carpeta no encontrada")


def _read(project: Project) -> ProjectRead:
    """Proyecto + partitura + ETag de la partitura."""
    stored = score_store.load(project)
    score: dict = {}
    if stored is not None:
        try:
            score = json.loads(stored.raw)
        except ValueError:
            stored = None
    return ProjectRead(
        **project.model_dump(exclude={"deleted_at"}), score=score, etag=stored.etag if stored else None
    )


def _looks_like_score(score: dict) -> bool:
    """Comprobación mínima de lo que manda el editor (D4): que sea un `.mu6` de
    AlphaTab con pistas y compases. La validación completa (sidecar) cuesta un
    proceso Node por guardado; la hacen las escrituras del MCP y la Score API."""
    return isinstance(score.get("tracks"), list) and isinstance(score.get("masterbars"), list)


def _purge_at(project: Project):
    return project.deleted_at + timedelta(days=get_settings().trash_days)


def _purge_expired(user_id: str, repos) -> list[Project]:
    """Purga lo que lleva en la papelera más de TRASH_DAYS; devuelve el resto."""
    now = utcnow()
    kept = []
    for project in repos.projects.list_trashed(user_id):
        if _purge_at(project) > now:
            kept.append(project)
            continue
        try:
            score_store.purge(repos, project)
        except Exception:  # noqa: BLE001 — se reintentará en la próxima visita
            logger.exception("No se pudo purgar el proyecto %s", project.id)
    return kept


@router.get("", response_model=list[ProjectSummary])
def list_projects(user: CurrentUser, repos: Repos) -> list[Project]:
    return repos.projects.list_for_owner(user.id)


@router.get("/trash", response_model=list[TrashedProject])
def list_trash(user: CurrentUser, repos: Repos) -> list[TrashedProject]:
    """Proyectos borrados que aún se pueden recuperar (los caducados se purgan aquí)."""
    kept = _purge_expired(user.id, repos)
    kept.sort(key=lambda p: p.deleted_at, reverse=True)
    return [TrashedProject(**p.model_dump(), purge_at=_purge_at(p)) for p in kept]


@router.post("", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
def create_project(data: ProjectCreate, user: CurrentUser, repos: Repos) -> ProjectRead:
    _validate_folder(data.folder_id, user.id, repos)
    project = repos.projects.create(
        Project(
            owner_id=user.id,
            title=data.title,
            artist=data.artist,
            description=data.description,
            folder_id=data.folder_id,
        )
    )
    return ProjectRead(**project.model_dump(), score={})


def build_project_from_midi(
    midi_bytes: bytes, title: str, folder_id: str | None, user, repos
) -> Project:
    """Convierte un MIDI en un proyecto Musix nuevo (cuantiza → sidecar → .mu6).

    Reutilizado por POST /projects/from-midi y POST /audio/jobs/{id}/to-project.
    Lanza HTTPException 400/503 si el sidecar rechaza el resultado o no está disponible.
    """
    if folder_id is not None:
        _validate_folder(folder_id, user.id, repos)
    try:
        return importer.create_project(repos, user.id, f"{title or 'midi'}.mid", midi_bytes, title=title,
                                       folder_id=folder_id, label="Importado de MIDI")
    except importer.ImportFailed as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except score_engine.ScoreEngineUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"score-engine no disponible: {exc}") from exc


@router.post("/from-midi", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
async def create_project_from_midi(
    user: CurrentUser,
    repos: Repos,
    file: UploadFile,
    title: str = Form(""),
    folder_id: str | None = Form(None),
) -> ProjectRead:
    """Crea un proyecto a partir de un fichero MIDI subido."""
    check_score_engine_quota(user.id)
    ext = Path(file.filename or "").suffix.lower()
    if ext not in (".mid", ".midi"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Sube un fichero .mid/.midi")
    data = await read_capped(file, MAX_MIDI_BYTES, "El MIDI")
    project = build_project_from_midi(data, title or Path(file.filename or "").stem, folder_id, user, repos)
    return _read(project)


@router.post("/import", response_model=ProjectRead, status_code=status.HTTP_201_CREATED)
async def import_project(
    user: CurrentUser,
    repos: Repos,
    file: UploadFile,
    folder_id: str | None = Form(None),
) -> ProjectRead:
    """Crea un proyecto a partir de un fichero (Guitar Pro, MusicXML, MuseScore, MIDI,
    .mu6…), p. ej. al soltarlo en la portada. Lo convierte el sidecar, como los
    enlaces de subida del MCP: queda guardado ya en formato Musix, con versión."""
    filename = Path(file.filename or "").name or "fichero"
    if Path(filename).suffix.lower() not in importer.SCORE_EXTS:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            f"Formato no soportado: {Path(filename).suffix or '(sin extensión)'}",
        )
    if folder_id:
        _validate_folder(folder_id, user.id, repos)
    check_score_engine_quota(user.id)
    data = await read_capped(file, MAX_SCORE_FILE_BYTES)
    try:
        project = importer.create_project(repos, user.id, filename, data, folder_id=folder_id or None)
    except importer.ImportFailed as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except score_engine.ScoreEngineUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "El conversor no está disponible ahora mismo.") from exc
    return _read(project)


@router.get("/{project_id}", response_model=ProjectRead)
def get_project(project_id: str, user: CurrentUser, repos: Repos) -> ProjectRead:
    project = _owned(project_id, user.id, repos)
    return _read(project)


CONFLICT_DETAIL = "La partitura ha cambiado en el servidor desde que la abriste"


@router.get("/{project_id}/state", response_model=ScoreState)
def score_state(project_id: str, user: CurrentUser, repos: Repos) -> ScoreState:
    """ETag actual sin descargar la partitura (aviso de recarga del editor)."""
    project = _owned(project_id, user.id, repos)
    stored = score_store.load(project)
    versions = repos.versions.list_for_project(project.id)
    latest = versions[0] if versions and stored and versions[0].etag == stored.etag else None
    return ScoreState(
        etag=stored.etag if stored else None,
        updated_at=project.updated_at,
        last_source=latest.source if latest else None,
        last_label=latest.label if latest else "",
    )


@router.get("/{project_id}/versions", response_model=list[VersionRead])
def list_versions(project_id: str, user: CurrentUser, repos: Repos) -> list[VersionRead]:
    project = _owned(project_id, user.id, repos)
    stored = score_store.load(project)
    current = stored.etag if stored else None
    out, marked = [], False
    for v in score_store.list_versions(repos, project):
        is_current = not marked and v.etag == current
        marked = marked or is_current
        out.append(VersionRead(**v.model_dump(), current=is_current))
    return out


@router.post("/{project_id}/versions/{version_id}/restore", response_model=ProjectSaved)
def restore_version(
    project_id: str, version_id: str, data: VersionRestore, user: CurrentUser, repos: Repos
) -> ProjectSaved:
    project = _owned(project_id, user.id, repos)
    version = repos.versions.get(project.id, version_id)
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Versión no encontrada")
    stored = score_store.load(project)
    if data.expected_etag is not None and data.expected_etag != (stored.etag if stored else None):
        raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_DETAIL)
    try:
        etag = score_store.restore(project, version, repos=repos, expected=stored)
    except score_store.ScoreConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_DETAIL) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_410_GONE, "La copia de esa versión ya no existe") from exc
    project.has_score = True
    project.updated_at = utcnow()
    project = repos.projects.update(project)
    return ProjectSaved(**project.model_dump(), etag=etag)


@router.patch("/{project_id}", response_model=ProjectSaved)
def update_project(
    project_id: str, data: ProjectUpdate, user: CurrentUser, repos: Repos
) -> ProjectSaved:
    project = _owned(project_id, user.id, repos)
    stored = score_store.load(project)
    etag = stored.etag if stored else None
    # Bloqueo optimista: si el cliente dice de qué versión partió y ya no es la
    # guardada (otra pestaña, un asistente vía MCP…), no se pisa nada.
    if data.score is not None and data.expected_etag is not None and data.expected_etag != etag:
        raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_DETAIL)
    if data.score is not None and not _looks_like_score(data.score):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "La partitura no es válida (faltan pistas o compases)")
    if data.title is not None:
        project.title = data.title
    if data.artist is not None:
        project.artist = data.artist
    if data.description is not None:
        project.description = data.description
    # Mover de carpeta: move_to_root tiene prioridad (folder_id = None).
    if data.move_to_root:
        project.folder_id = None
    elif data.folder_id is not None:
        _validate_folder(data.folder_id, user.id, repos)
        project.folder_id = data.folder_id
    if data.score is not None:
        try:
            etag = score_store.save(
                project, data.score, repos=repos, source="editor",
                expected=stored if data.expected_etag is not None else score_store.UNCHECKED,
            )
        except score_store.ScoreConflict as exc:
            raise HTTPException(status.HTTP_409_CONFLICT, CONFLICT_DETAIL) from exc
        project.has_score = True
    project.updated_at = utcnow()
    project = repos.projects.update(project)
    return ProjectSaved(**project.model_dump(), etag=etag)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(project_id: str, user: CurrentUser, repos: Repos) -> None:
    """Manda el proyecto a la papelera (se purga solo pasados TRASH_DAYS)."""
    project = _owned(project_id, user.id, repos)
    project.deleted_at = utcnow()
    repos.projects.update(project)


@router.post("/{project_id}/restore", response_model=ProjectSummary)
def restore_project(project_id: str, user: CurrentUser, repos: Repos) -> Project:
    """Saca un proyecto de la papelera (a la raíz si su carpeta ya no existe)."""
    project = repos.projects.get_owned(project_id, user.id, include_deleted=True)
    if project is None or project.deleted_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No está en la papelera")
    if project.folder_id and repos.folders.get_owned(project.folder_id, user.id) is None:
        project.folder_id = None
    project.deleted_at = None
    return repos.projects.update(project)


@router.delete("/{project_id}/purge", status_code=status.HTTP_204_NO_CONTENT)
def purge_project(project_id: str, user: CurrentUser, repos: Repos) -> None:
    """Borra del todo un proyecto que ya está en la papelera. Irreversible."""
    project = repos.projects.get_owned(project_id, user.id, include_deleted=True)
    if project is None or project.deleted_at is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No está en la papelera")
    score_store.purge(repos, project)


@router.post("/{project_id}/file", response_model=ProjectRead)
async def upload_file(
    project_id: str, file: UploadFile, user: CurrentUser, repos: Repos
) -> ProjectRead:
    project = _owned(project_id, user.id, repos)
    ext = Path(file.filename or "").suffix.lower()
    if ext not in SUPPORTED_IMPORT:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            f"Formato no soportado: {ext or '(sin extensión)'}",
        )
    data = await read_capped(file, MAX_SCORE_FILE_BYTES)
    get_storage().put(original_key(user.id, project_id, ext), data)
    project.original_filename = file.filename
    project.updated_at = utcnow()

    # Best-effort: extraer metadatos con PyGuitarPro (formatos gp3-5). Requiere
    # un path en disco, así que usamos un temporal.
    if ext in {".gp3", ".gp4", ".gp5"}:
        try:
            import guitarpro

            with tempfile.NamedTemporaryFile(suffix=ext, delete=True) as tmp:
                tmp.write(data)
                tmp.flush()
                song = guitarpro.parse(tmp.name)
            if not project.title or project.title == "Sin título":
                project.title = song.title or project.title
            project.artist = song.artist or project.artist
        except Exception:
            pass  # no bloquear la subida si el parseo falla

    # Best-effort: metadatos de MuseScore (.mscz / .mscx).
    elif ext in {".mscz", ".mscx"}:
        try:
            title, composer = _musescore_meta(data, ext)
            if title and (not project.title or project.title == "Sin título"):
                project.title = title
            if composer:
                project.artist = composer
        except Exception:
            pass  # no bloquear la subida si el parseo falla

    project = repos.projects.update(project)
    return _read(project)


@router.get("/{project_id}/file")
def download_file(project_id: str, user: CurrentUser, repos: Repos) -> Response:
    project = _owned(project_id, user.id, repos)
    if not project.original_filename:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "El proyecto no tiene fichero original")
    ext = Path(project.original_filename).suffix.lower()
    try:
        data = get_storage().get(original_key(user.id, project_id, ext))
    except FileNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Fichero no encontrado en el almacenamiento")
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{project.original_filename}"'},
    )

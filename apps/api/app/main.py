import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from starlette.routing import Route

from .config import get_settings
from .database import init_db
from .routers import (
    admin, audio, auth, contact, folders, instruments, oauth, projects, render, score, tokens, transfer,
)
from .schemas import PublicConfig
from .services.limits import BodyLimitMiddleware
from .storage import get_storage
from .storage.caching import CachingStorage

logger = logging.getLogger(__name__)
settings = get_settings()

# Servidor MCP (`/mcp`): se construye aquí y se arranca en el lifespan.
mcp_endpoint = None
if settings.mcp_enabled:
    from .mcp_server import McpEndpoint

    mcp_endpoint = McpEndpoint()


async def _cache_sweeper() -> None:
    """Barre periódicamente la caché local borrando ficheros más antiguos que el TTL."""
    storage = get_storage()
    if not isinstance(storage, CachingStorage):
        return
    while True:
        await asyncio.sleep(6 * 3600)  # cada 6 horas
        try:
            removed = await asyncio.to_thread(storage.sweep_expired)
            if removed:
                logger.info("Caché: %d ficheros caducados eliminados", removed)
        except Exception:  # noqa: BLE001
            logger.exception("Fallo barriendo la caché")


async def _sync_soundbanks() -> None:
    """Descarga de S3 los soundbanks que falten. En segundo plano: con el volumen
    vacío son ~760 MB y varios minutos, y la API no puede quedarse sin responder
    mientras tanto (solo el render espera a tenerlos). boto3 escribe cada fichero
    en uno temporal y lo renombra al final, así que nunca se lee uno a medias."""
    try:
        from .soundbanks_sync import sync_soundbanks_from_s3

        await asyncio.to_thread(sync_soundbanks_from_s3)
    except Exception:  # noqa: BLE001
        logger.exception("Fallo sincronizando soundbanks desde S3")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    tasks = [asyncio.create_task(_sync_soundbanks()), asyncio.create_task(_cache_sweeper())]
    try:
        if mcp_endpoint is not None:
            async with mcp_endpoint.run():
                yield
        else:
            yield
    finally:
        for task in tasks:
            task.cancel()


app = FastAPI(title="Musix API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Tope global del cuerpo de las peticiones (S15); cada endpoint aplica además el suyo.
app.add_middleware(BodyLimitMiddleware)

app.include_router(auth.router)
app.include_router(contact.router)
app.include_router(folders.router)
app.include_router(projects.router)
app.include_router(score.router)
app.include_router(audio.router)
app.include_router(render.router)
app.include_router(instruments.router)
app.include_router(admin.router)
app.include_router(tokens.router)
app.include_router(oauth.router)
app.include_router(transfer.router)
if mcp_endpoint is not None:
    # `/mcp` y `/.well-known/oauth-protected-resource/mcp` (RFC 9728).
    for path in mcp_endpoint.paths:
        app.router.routes.append(Route(path, endpoint=mcp_endpoint))


LOW_DISK_BYTES = 2 * 1024**3  # 2 GiB
LOW_DISK_RATIO = 0.05


def _disk_low(path) -> bool:
    import shutil

    try:
        usage = shutil.disk_usage(path)
    except OSError:
        return False
    return usage.free < LOW_DISK_BYTES or usage.free / usage.total < LOW_DISK_RATIO


@app.get("/api/health", tags=["meta"])
def health() -> dict:
    """Vivo (200) siempre que responda. `degraded` si queda poco disco donde se
    guardan la caché y los temporales: lo vigila el chequeo externo (uptime.yml),
    sin dar cifras a quien pregunte."""
    if _disk_low(settings.files_dir if settings.files_dir.exists() else "/"):
        return {"status": "degraded", "checks": {"disk": "low"}}
    return {"status": "ok"}


@app.get("/api/public-config", response_model=PublicConfig, tags=["meta"])
def public_config() -> PublicConfig:
    """Config no secreta para el frontend (clave pública de captcha, etc.)."""
    return PublicConfig(
        turnstile_site_key=settings.captcha_site_key,
        google_enabled=settings.google_enabled,
        registration_enabled=settings.allow_registration,
        auth_disabled=settings.auth_disabled,
    )

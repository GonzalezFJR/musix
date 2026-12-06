"""Visor de partituras dentro del chat (extensión MCP Apps, fase M5).

`show_score` devuelve un resumen en texto (para clientes sin MCP Apps) y, en
`structuredContent`, lo que necesita el visor: un enlace firmado de lectura de
la partitura y el rango a mostrar. El cliente pinta `ui://musix/score-viewer.html`
en un iframe; el visor renderiza y reproduce en el navegador del usuario, así que
no gasta CPU del servidor y es para todas las cuentas (permiso de lectura).
"""

from __future__ import annotations

from typing import Annotated, Optional

from mcp.server.apps import Apps, ResourceCsp
from mcp.types import CallToolResult, TextContent, ToolAnnotations
from pydantic import Field

from .config import get_settings
from .mcp_viewer_html import TEMPLATE
from .services import transfer

VIEWER_URI = "ui://musix/score-viewer.html"
# Sube con cada cambio del visor que deba saltarse la caché de alphaTab.min.js.
VIEWER_VERSION = "1"


def viewer_html(base: str) -> str:
    return TEMPLATE.replace("{base}", base).replace("{version}", VIEWER_VERSION)


def build_apps() -> Apps:
    from .mcp_server import _call, _owned, _project_url, _stored

    base = get_settings().public_base_url.rstrip("/")
    apps = Apps()
    apps.add_html_resource(
        VIEWER_URI,
        viewer_html(base),
        name="Musix score viewer",
        title="Partitura",
        description="Score and tablature viewer with playback, rendered in the user's browser.",
        # AlphaTab, la fuente y el SoundFont son estáticos de la web; la partitura
        # llega por un enlace firmado de la API. Todo en el mismo origen.
        csp=ResourceCsp(connect_domains=[base], resource_domains=[base]),
        prefers_border=True,
    )

    @apps.tool(
        resource_uri=VIEWER_URI,
        name="show_score",
        title="Show score",
        annotations=ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True,
                                    openWorldHint=False),
        description=(
            "Show a project's score to the user as rendered notation/tablature with a play "
            "button, inside the chat (in clients that support MCP Apps; elsewhere it returns a "
            "link to open it in Musix). Use it when the user wants to see or hear the music, "
            "e.g. after editing bars. Rendering and playback happen in the user's browser. "
            "Bars are 0-based and inclusive; by default the whole score, first track."
        ),
    )
    def show_score(
        project_id: str,
        track: Annotated[int, Field(ge=0, description="Track index to show first (the user can switch).")] = 0,
        from_bar: Annotated[int, Field(ge=0, description="First bar to show, 0-based.")] = 0,
        to_bar: Annotated[Optional[int], Field(ge=0, description="Last bar to show, 0-based, inclusive.")] = None,
    ) -> CallToolResult:
        with _call("show_score") as c:
            p = _owned(c, project_id)
            _stored(p)  # error claro si el proyecto no tiene partitura
            if to_bar is not None and to_bar < from_bar:
                to_bar = from_bar
            url, expires = transfer.download_url(c.user.id, filename=f"{p.title}.mu6", project_id=p.id, fmt="mu6")
            open_url = _project_url(p.id)
            data = {"project_id": p.id, "title": p.title, "artist": p.artist or "", "track": track,
                    "from_bar": from_bar, "to_bar": to_bar, "score_url": url, "expires_at": expires,
                    "open_url": open_url}
            bars = f"bars {from_bar}–{to_bar}" if to_bar is not None else (f"from bar {from_bar}" if from_bar else "all bars")
            text = c.text(f"Showing «{p.title}» ({bars}, track {track}) in the score viewer. "
                          f"If it doesn't appear, the user can open it at {open_url}")
            return CallToolResult(content=[TextContent(type="text", text=text)], structured_content=data)

    return apps

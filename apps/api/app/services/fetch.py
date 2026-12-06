"""Descargar un fichero de una URL pública sin abrir la puerta a SSRF (M4).

`import_from_url` y los trabajos de audio con `url` piden al servidor que descargue
algo que indica un cliente. Sin cuidado, eso sirve para alcanzar la red interna de
minibox (LAN, tailscale, metadatos de nube, el propio Docker). Por eso:

  • Solo `https`, puerto 443.
  • El nombre se resuelve aquí y TODAS sus IP deben ser públicas (`is_global`):
    fuera loopback, privadas, link-local (169.254.x), CGNAT/tailscale (100.64/10)…
  • La conexión va a la IP ya comprobada (con SNI y Host del nombre): un DNS que
    cambie entre la comprobación y la conexión (rebinding) no cuela otra IP.
  • Redirecciones a mano (máx. 3), cada una comprobada igual.
  • Tope de bytes y de tiempo total.
"""

from __future__ import annotations

import http.client
import ipaddress
import re
import socket
import ssl
import time
from pathlib import PurePosixPath
from urllib.parse import unquote, urljoin, urlsplit

MAX_REDIRECTS = 3
TIMEOUT = 30.0
CHUNK = 256 * 1024

# Para cuando la URL no trae extensión.
CONTENT_TYPE_EXT = {
    "audio/mpeg": ".mp3", "audio/mp3": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav",
    "audio/wave": ".wav", "audio/flac": ".flac", "audio/x-flac": ".flac", "audio/ogg": ".ogg",
    "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/aac": ".aac", "audio/midi": ".mid",
    "audio/x-midi": ".mid", "application/vnd.recordare.musicxml+xml": ".musicxml",
    "application/vnd.recordare.musicxml": ".mxl",
}


class FetchError(ValueError):
    """No se pudo (o no se debe) descargar (mensaje legible)."""


def _public_ip(host: str) -> str:
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise FetchError(f"No se pudo resolver {host}") from exc
    addrs = sorted({info[4][0] for info in infos}, key=lambda a: ":" in a)  # IPv4 primero
    if not addrs:
        raise FetchError(f"No se pudo resolver {host}")
    for addr in addrs:
        ip = ipaddress.ip_address(addr.split("%")[0])
        if not ip.is_global or ip.is_multicast:
            raise FetchError("Esa dirección no es pública: solo se descargan ficheros de Internet")
    return addrs[0]


class _PinnedHTTPS(http.client.HTTPSConnection):
    """HTTPS a una IP fija, validando el certificado contra el nombre."""

    def __init__(self, host: str, ip: str, timeout: float) -> None:
        super().__init__(host, 443, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self) -> None:
        sock = socket.create_connection((self._ip, 443), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def check_url(url: str) -> tuple[str, str]:
    """(host, ruta con query) si la URL es aceptable; lanza FetchError si no."""
    parts = urlsplit(url.strip())
    if parts.scheme != "https":
        raise FetchError("Solo se admiten enlaces https://")
    if not parts.hostname or parts.username or parts.password:
        raise FetchError("URL no válida")
    if parts.port not in (None, 443):
        raise FetchError("Solo se admite el puerto 443")
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query
    return parts.hostname, path


def _filename(url: str, disposition: str, content_type: str) -> str:
    m = re.search(r"filename\*?=(?:UTF-8'')?\"?([^\";]+)\"?", disposition or "", re.I)
    name = unquote(m.group(1)) if m else unquote(PurePosixPath(urlsplit(url).path).name)
    name = PurePosixPath(name.replace("\\", "/")).name.strip() or "descarga"
    if not PurePosixPath(name).suffix:
        name += CONTENT_TYPE_EXT.get(content_type.split(";")[0].strip().lower(), "")
    return name[:200]


def fetch(url: str, max_bytes: int) -> tuple[bytes, str]:
    """Descarga `url` y devuelve (contenido, nombre de fichero)."""
    deadline = time.monotonic() + TIMEOUT
    current = url.strip()
    for _ in range(MAX_REDIRECTS + 1):
        host, path = check_url(current)
        ip = _public_ip(host)
        left = deadline - time.monotonic()
        if left <= 0:
            raise FetchError("La descarga tardó demasiado")
        conn = _PinnedHTTPS(host, ip, timeout=min(left, 15.0))
        try:
            conn.request("GET", path, headers={"User-Agent": "Musix/1.0 (+https://mu6.es)", "Accept": "*/*"})
            resp = conn.getresponse()
            if resp.status in (301, 302, 303, 307, 308):
                location = resp.getheader("Location")
                if not location:
                    raise FetchError("Redirección sin destino")
                current = urljoin(current, location)
                continue
            if resp.status != 200:
                raise FetchError(f"El servidor respondió {resp.status}")
            declared = resp.getheader("Content-Length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise FetchError(f"El fichero supera el máximo ({max_bytes // (1024 * 1024)} MB)")
            parts: list[bytes] = []
            total = 0
            while chunk := resp.read(CHUNK):
                total += len(chunk)
                if total > max_bytes:
                    raise FetchError(f"El fichero supera el máximo ({max_bytes // (1024 * 1024)} MB)")
                if time.monotonic() > deadline:
                    raise FetchError("La descarga tardó demasiado")
                parts.append(chunk)
            name = _filename(current, resp.getheader("Content-Disposition", ""),
                             resp.getheader("Content-Type", ""))
            return b"".join(parts), name
        except (OSError, http.client.HTTPException) as exc:
            raise FetchError(f"No se pudo descargar: {exc}") from exc
        finally:
            conn.close()
    raise FetchError("Demasiadas redirecciones")

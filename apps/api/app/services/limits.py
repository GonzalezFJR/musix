"""Topes de tamaño de lo que entra por HTTP (S15).

Dos capas:
  • `BodyLimitMiddleware`: ninguna petición puede traer más de `MAX_BODY_BYTES`,
    ni declarándolo (Content-Length) ni enviándolo a trozos. Sin esto, el parser
    multipart vuelca a disco cualquier tamaño antes de que el endpoint mire nada.
  • `read_capped`: cada endpoint lee su fichero por trozos con SU tope, sin
    cargarlo entero en memoria si se pasa.
"""

from __future__ import annotations

from fastapi import HTTPException, UploadFile

MB = 1024 * 1024
# El mayor fichero legítimo es el audio del Audio Lab (100 MB) + el multipart.
MAX_BODY_BYTES = 110 * MB
CHUNK = MB


def too_large(max_bytes: int, what: str = "El fichero") -> HTTPException:
    return HTTPException(
        413,
        f"{what} supera el tamaño máximo ({max_bytes // MB} MB)",
    )


async def read_capped(file: UploadFile, max_bytes: int, what: str = "El fichero") -> bytes:
    parts: list[bytes] = []
    total = 0
    while chunk := await file.read(CHUNK):
        total += len(chunk)
        if total > max_bytes:
            raise too_large(max_bytes, what)
        parts.append(chunk)
    return b"".join(parts)


def read_capped_sync(file, max_bytes: int, what: str = "El fichero") -> bytes:
    """Igual, para endpoints síncronos (`UploadFile.file`)."""
    data = file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise too_large(max_bytes, what)
    return data


class BodyLimitMiddleware:
    def __init__(self, app, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = dict(scope.get("headers") or []).get(b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > self.max_bytes:
            await self._reject(send)
            return

        seen = 0
        limit = self.max_bytes

        async def limited_receive():
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise _BodyTooLarge()
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _BodyTooLarge:
            # Si la respuesta ya empezó no se puede cambiar; en la práctica el
            # cuerpo se lee entero antes de responder.
            await self._reject(send)

    async def _reject(self, send) -> None:
        body = b'{"detail":"La peticion es demasiado grande"}'
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"),
                                (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


class _BodyTooLarge(Exception):
    pass

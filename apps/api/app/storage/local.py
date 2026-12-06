"""Almacenamiento local en disco. Impl. por defecto en desarrollo."""

from __future__ import annotations

import os
import shutil
import threading
from pathlib import Path

from .base import PreconditionFailed, StorageBackend

# Un solo proceso escribe partituras (la API): un cerrojo basta para que comparar y
# escribir sea atómico. La escritura va a un temporal + rename (nunca a medias).
_put_if_lock = threading.Lock()


class LocalStorage(StorageBackend):
    def __init__(self, root: Path):
        self.root = Path(root)

    def _path(self, key: str) -> Path:
        # Las claves usan "/" como separador lógico; las mapeamos a subrutas.
        p = (self.root / key).resolve()
        # Defensa básica contra path traversal.
        if not str(p).startswith(str(self.root.resolve())):
            raise ValueError(f"Clave fuera de la raíz de almacenamiento: {key}")
        return p

    def put(self, key: str, data: bytes) -> None:
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_name(f".{p.name}.{threading.get_ident()}.tmp")
        tmp.write_bytes(data)
        os.replace(tmp, p)

    def put_if(self, key: str, data: bytes, *, previous: bytes) -> None:
        with _put_if_lock:
            try:
                current = self.get(key)
            except FileNotFoundError as exc:
                raise PreconditionFailed(key) from exc
            if current != previous:
                raise PreconditionFailed(key)
            self.put(key, data)

    def get(self, key: str) -> bytes:
        p = self._path(key)
        if not p.exists():
            raise FileNotFoundError(key)
        return p.read_bytes()

    def delete(self, key: str) -> None:
        p = self._path(key)
        if p.exists():
            p.unlink()

    def delete_prefix(self, prefix: str) -> None:
        p = self._path(prefix)
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            p.unlink()

    def exists(self, key: str) -> bool:
        return self._path(key).exists()

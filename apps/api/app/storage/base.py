"""Abstracción de almacenamiento de ficheros de proyecto.

Cada usuario tiene una jerarquía de claves:

    users/{user_id}/projects/{project_id}/score.mu6      (formato propio JSON)
    users/{user_id}/projects/{project_id}/original{ext}  (fichero importado)

Las implementaciones concretas (local, S3) traducen estas claves a rutas de
disco o a objetos del bucket. Lo "gordo" (el score) vive aquí, no en la BD.
"""

from __future__ import annotations

from abc import ABC, abstractmethod


class PreconditionFailed(Exception):
    """La escritura condicional no se hizo: el objeto ya no es el que se esperaba."""


class StorageBackend(ABC):
    @abstractmethod
    def put(self, key: str, data: bytes) -> None:
        """Guarda (o sobrescribe) el objeto en `key`."""

    @abstractmethod
    def get(self, key: str) -> bytes:
        """Devuelve los bytes del objeto. Lanza FileNotFoundError si no existe."""

    @abstractmethod
    def delete(self, key: str) -> None:
        """Borra el objeto si existe (idempotente)."""

    @abstractmethod
    def delete_prefix(self, prefix: str) -> None:
        """Borra todos los objetos bajo `prefix` (idempotente)."""

    @abstractmethod
    def exists(self, key: str) -> bool:
        """True si el objeto existe."""

    @abstractmethod
    def put_if(self, key: str, data: bytes, *, previous: bytes) -> None:
        """Guarda `data` solo si el objeto sigue siendo exactamente `previous`
        (comparar y escribir de forma atómica). Si no → `PreconditionFailed`."""


def project_prefix(user_id: str, project_id: str) -> str:
    return f"users/{user_id}/projects/{project_id}"


def score_key(user_id: str, project_id: str) -> str:
    return f"{project_prefix(user_id, project_id)}/score.mu6"


def version_key(user_id: str, project_id: str, version_id: str) -> str:
    return f"{project_prefix(user_id, project_id)}/versions/{version_id}.mu6.gz"


def original_key(user_id: str, project_id: str, ext: str) -> str:
    return f"{project_prefix(user_id, project_id)}/original{ext}"


# ── Audio Lab: análisis / separación / transcripción ─────────────
#   users/{user_id}/audio/{job_id}/input{ext}
#   users/{user_id}/audio/{job_id}/<artefacto>   (stems, .mid, analysis.json, …)
def audio_prefix(user_id: str, job_id: str) -> str:
    return f"users/{user_id}/audio/{job_id}"


def audio_input_key(user_id: str, job_id: str, ext: str) -> str:
    return f"{audio_prefix(user_id, job_id)}/input{ext}"


def audio_output_key(user_id: str, job_id: str, name: str) -> str:
    return f"{audio_prefix(user_id, job_id)}/{name}"

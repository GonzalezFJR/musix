"""Registro de auditoría: acciones de administración y de seguridad (S17).

`record` nunca lanza: perder una línea de auditoría no debe tumbar la acción.
"""

from __future__ import annotations

import logging
from typing import Optional

from .models import AuditEvent, User

logger = logging.getLogger(__name__)


def record(repos, actor: Optional[User], action: str, target: str = "", detail: str = "") -> None:
    try:
        repos.audit.record(
            AuditEvent(
                actor_id=actor.id if actor else "",
                actor_email=actor.email if actor else "",
                action=action,
                target=target,
                detail=detail[:500],
            )
        )
    except Exception:  # noqa: BLE001
        logger.exception("No se pudo registrar el evento de auditoría %s", action)

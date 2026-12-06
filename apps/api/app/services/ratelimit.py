"""Freno de fuerza bruta en memoria (ventana deslizante de fallos por clave).

Suficiente para un único proceso de API (el despliegue actual). Si algún día hay
varias réplicas, mover el contador a DynamoDB (item con TTL) o a un edge/WAF.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict, deque


class FailureLimiter:
    def __init__(self, max_failures: int, window_seconds: int) -> None:
        self.max_failures = max_failures
        self.window = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def _prune(self, key: str, now: float) -> deque[float]:
        hits = self._hits[key]
        while hits and now - hits[0] > self.window:
            hits.popleft()
        if not hits:
            self._hits.pop(key, None)
        return hits

    def blocked(self, *keys: str) -> bool:
        now = time.monotonic()
        with self._lock:
            return any(len(self._prune(k, now)) >= self.max_failures for k in keys)

    def fail(self, *keys: str) -> None:
        now = time.monotonic()
        with self._lock:
            for k in keys:
                self._prune(k, now)
                self._hits[k].append(now)

    def reset(self, *keys: str) -> None:
        with self._lock:
            for k in keys:
                self._hits.pop(k, None)


class RateLimiter:
    """Tope de eventos por clave y ventana (p. ej. llamadas al MCP por usuario)."""

    def __init__(self, max_events: int, window_seconds: int) -> None:
        self._inner = FailureLimiter(max_events, window_seconds)

    def allow(self, key: str) -> bool:
        """Cuenta un evento; False si la clave ya agotó su cupo en la ventana."""
        if self._inner.blocked(key):
            return False
        self._inner.fail(key)
        return True

    def reset(self) -> None:
        with self._inner._lock:
            self._inner._hits.clear()


# Llamadas REST que arrancan el sidecar de partituras (Score API, MIDI→proyecto):
# están abiertas a todas las cuentas y cada una es un proceso Node. El MCP tiene
# su propio límite (MCP_CALLS_PER_MINUTE).
score_engine_limiter = RateLimiter(60, 60)


def check_score_engine_quota(user_id: str) -> None:
    from fastapi import HTTPException

    if not score_engine_limiter.allow(user_id):
        raise HTTPException(429, "Demasiadas operaciones de partitura seguidas. Espera un minuto.")

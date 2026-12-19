from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from app.core.config import settings

READ_ONLY_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class FireflyWriteBlockedError(Exception):
    """Raised when a mutating Firefly III request is blocked in DEV read-only mode."""

    def __init__(self, method: str, path: str) -> None:
        self.method = method.upper()
        self.path = path
        self.message = (
            f"DEV read-only mode: blocked {self.method} {self.path} — "
            "enable Firefly writes in the DEV navbar control to proceed."
        )
        super().__init__(self.message)


class WriteToggleForbiddenError(Exception):
    """Raised when attempting to toggle Firefly writes outside APP_ENV=dev."""

    def __init__(
        self,
        message: str = "Firefly write toggle is only available when APP_ENV=dev.",
    ) -> None:
        super().__init__(message)


@dataclass(frozen=True)
class EnvironmentStatus:
    """Snapshot of the runtime environment and Firefly write-gate state."""

    app_env: Literal["prod", "dev"]
    firefly_writes_enabled: bool
    firefly_writes_expires_at: Optional[datetime]
    auto_relock_minutes: int


class FireflyWriteGuard:
    """Thread-safe in-memory write gate for Firefly III calls in APP_ENV=dev."""

    def __init__(
        self,
        app_env_getter: Callable[[], Literal["prod", "dev"]],
        ttl_minutes_getter: Callable[[], int],
        monotonic_fn: Callable[[], float] = time.monotonic,
        utc_now_fn: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._app_env_getter = app_env_getter
        self._ttl_minutes_getter = ttl_minutes_getter
        self._monotonic_fn = monotonic_fn
        self._utc_now_fn = utc_now_fn
        self._lock = threading.Lock()
        self._deadline_monotonic: Optional[float] = None
        self._expires_at_utc: Optional[datetime] = None

    def _clear_if_expired_locked(self) -> None:
        if self._deadline_monotonic is not None and self._monotonic_fn() >= self._deadline_monotonic:
            self._deadline_monotonic = None
            self._expires_at_utc = None

    def is_write_allowed(self) -> bool:
        if self._app_env_getter() == "prod":
            return True
        with self._lock:
            self._clear_if_expired_locked()
            return self._deadline_monotonic is not None

    def get_status(self) -> EnvironmentStatus:
        app_env = self._app_env_getter()
        ttl_minutes = self._ttl_minutes_getter()
        if app_env == "prod":
            return EnvironmentStatus(
                app_env="prod",
                firefly_writes_enabled=True,
                firefly_writes_expires_at=None,
                auto_relock_minutes=ttl_minutes,
            )
        with self._lock:
            self._clear_if_expired_locked()
            return EnvironmentStatus(
                app_env="dev",
                firefly_writes_enabled=self._deadline_monotonic is not None,
                firefly_writes_expires_at=self._expires_at_utc,
                auto_relock_minutes=ttl_minutes,
            )

    def set_writes_enabled(self, enabled: bool) -> EnvironmentStatus:
        app_env = self._app_env_getter()
        if app_env != "dev":
            raise WriteToggleForbiddenError()

        ttl_minutes = self._ttl_minutes_getter()
        with self._lock:
            if enabled:
                self._deadline_monotonic = self._monotonic_fn() + (ttl_minutes * 60.0)
                self._expires_at_utc = self._utc_now_fn() + timedelta(minutes=ttl_minutes)
            else:
                self._deadline_monotonic = None
                self._expires_at_utc = None

            return EnvironmentStatus(
                app_env="dev",
                firefly_writes_enabled=self._deadline_monotonic is not None,
                firefly_writes_expires_at=self._expires_at_utc,
                auto_relock_minutes=ttl_minutes,
            )

    def reset(self) -> None:
        with self._lock:
            self._deadline_monotonic = None
            self._expires_at_utc = None


firefly_write_guard = FireflyWriteGuard(
    app_env_getter=lambda: settings.APP_ENV,
    ttl_minutes_getter=lambda: settings.DEV_FIREFLY_WRITE_TTL_MINUTES,
)

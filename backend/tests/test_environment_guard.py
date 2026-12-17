from datetime import datetime, timedelta, timezone

import httpx
import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.core.environment import (
    READ_ONLY_HTTP_METHODS,
    FireflyWriteBlockedError,
    FireflyWriteGuard,
    WriteToggleForbiddenError,
)


def test_settings_defaults_and_env_normalization(monkeypatch):
    monkeypatch.delenv("APP_ENV", raising=False)
    monkeypatch.delenv("DEV_FIREFLY_WRITE_TTL_MINUTES", raising=False)

    default_settings = Settings(_env_file=None)
    assert default_settings.APP_ENV == "prod"
    assert default_settings.DEV_FIREFLY_WRITE_TTL_MINUTES == 15

    dev_settings = Settings(_env_file=None, APP_ENV=" DEV ")
    assert dev_settings.APP_ENV == "dev"

    prod_settings = Settings(_env_file=None, APP_ENV="PROD")
    assert prod_settings.APP_ENV == "prod"

    with pytest.raises(ValidationError):
        Settings(_env_file=None, APP_ENV="staging")


def test_settings_ttl_bounds():
    assert Settings(_env_file=None, DEV_FIREFLY_WRITE_TTL_MINUTES=1).DEV_FIREFLY_WRITE_TTL_MINUTES == 1
    assert Settings(_env_file=None, DEV_FIREFLY_WRITE_TTL_MINUTES=120).DEV_FIREFLY_WRITE_TTL_MINUTES == 120

    for invalid_ttl in (0, -5, 121):
        with pytest.raises(ValidationError):
            Settings(_env_file=None, DEV_FIREFLY_WRITE_TTL_MINUTES=invalid_ttl)


def test_firefly_write_blocked_error_hierarchy_and_fields():
    assert issubclass(FireflyWriteBlockedError, Exception)
    assert not issubclass(FireflyWriteBlockedError, httpx.HTTPError)
    assert not issubclass(FireflyWriteBlockedError, RuntimeError)
    assert READ_ONLY_HTTP_METHODS == frozenset({"GET", "HEAD", "OPTIONS"})

    err = FireflyWriteBlockedError("post", "/api/v1/transactions")
    assert err.method == "POST"
    assert err.path == "/api/v1/transactions"
    assert "DEV read-only mode" in err.message
    assert "POST /api/v1/transactions" in err.message
    assert "DEV banner" in err.message


def test_firefly_write_guard_in_prod_is_always_enabled_and_immutable():
    guard = FireflyWriteGuard(
        app_env_getter=lambda: "prod",
        ttl_minutes_getter=lambda: 15,
    )

    assert guard.is_write_allowed() is True
    status = guard.get_status()
    assert status.app_env == "prod"
    assert status.firefly_writes_enabled is True
    assert status.firefly_writes_expires_at is None
    assert status.auto_relock_minutes == 15

    with pytest.raises(WriteToggleForbiddenError):
        guard.set_writes_enabled(True)
    with pytest.raises(WriteToggleForbiddenError):
        guard.set_writes_enabled(False)


def test_firefly_write_guard_in_dev_unlocks_expires_and_relocks():
    mono = 100.0
    now_utc = datetime(2026, 12, 18, 10, 0, 0, tzinfo=timezone.utc)

    guard = FireflyWriteGuard(
        app_env_getter=lambda: "dev",
        ttl_minutes_getter=lambda: 15,
        monotonic_fn=lambda: mono,
        utc_now_fn=lambda: now_utc,
    )

    # Defaults to locked
    assert guard.is_write_allowed() is False
    initial_status = guard.get_status()
    assert initial_status.app_env == "dev"
    assert initial_status.firefly_writes_enabled is False
    assert initial_status.firefly_writes_expires_at is None
    assert initial_status.auto_relock_minutes == 15

    # Unlock for 15 minutes
    unlocked_status = guard.set_writes_enabled(True)
    expected_expiry = now_utc + timedelta(minutes=15)
    assert unlocked_status.firefly_writes_enabled is True
    assert unlocked_status.firefly_writes_expires_at == expected_expiry
    assert guard.is_write_allowed() is True

    # Just before deadline: still unlocked
    mono = 100.0 + (15 * 60) - 0.1
    assert guard.is_write_allowed() is True
    assert guard.get_status().firefly_writes_enabled is True

    # At deadline: automatically relocks transparently
    mono = 100.0 + (15 * 60)
    assert guard.is_write_allowed() is False
    expired_status = guard.get_status()
    assert expired_status.firefly_writes_enabled is False
    assert expired_status.firefly_writes_expires_at is None

    # Manual re-lock before expiry
    guard.set_writes_enabled(True)
    assert guard.is_write_allowed() is True
    relocked_status = guard.set_writes_enabled(False)
    assert relocked_status.firefly_writes_enabled is False
    assert relocked_status.firefly_writes_expires_at is None
    assert guard.is_write_allowed() is False

    # Reset clears unlocked state
    guard.set_writes_enabled(True)
    assert guard.is_write_allowed() is True
    guard.reset()
    assert guard.is_write_allowed() is False
    assert guard.get_status().firefly_writes_expires_at is None

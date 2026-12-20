import asyncio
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
    assert "DEV navbar control" in err.message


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


def test_firefly_client_write_gate_blocks_mutations_and_logs_without_token(caplog):
    import logging

    from app.services.firefly import FireflyClient

    seen_requests: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append((request.method, request.url.path))
        if request.method == "GET":
            return httpx.Response(
                200,
                json={"data": {"attributes": {"version": "6.1.0"}}},
            )
        return httpx.Response(200, json={"data": {"id": "99"}})

    guard = FireflyWriteGuard(
        app_env_getter=lambda: "dev",
        ttl_minutes_getter=lambda: 15,
    )
    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    client = FireflyClient(
        base_url="http://mock-firefly",
        token="super-secret-firefly-token",
        client=mock_http,
        write_guard=guard,
    )

    async def _run() -> None:
        try:
            # Read-only GET succeeds
            about = await client.get_about()
            assert about["data"]["attributes"]["version"] == "6.1.0"
            assert seen_requests == [("GET", "/api/v1/about")]

            with caplog.at_level(logging.INFO, logger="app.services.firefly"):
                # POST create_transaction blocked
                with pytest.raises(FireflyWriteBlockedError) as post_exc:
                    await client.create_transaction({"transactions": [{"description": "Test Milk"}]})
                assert post_exc.value.method == "POST"
                assert post_exc.value.path == "/api/v1/transactions"

                # POST create_tag blocked
                with pytest.raises(FireflyWriteBlockedError) as tag_exc:
                    await client.create_tag("Organic")
                assert tag_exc.value.method == "POST"
                assert tag_exc.value.path == "/api/v1/tags"

                # PUT update_transaction blocked
                with pytest.raises(FireflyWriteBlockedError) as put_exc:
                    await client.update_transaction(42, {"transactions": [{"description": "Edited"}]})
                assert put_exc.value.method == "PUT"
                assert put_exc.value.path == "/api/v1/transactions/42"

                # DELETE delete_transaction blocked
                with pytest.raises(FireflyWriteBlockedError) as del_exc:
                    await client.delete_transaction(42)
                assert del_exc.value.method == "DELETE"
                assert del_exc.value.path == "/api/v1/transactions/42"

                # PATCH blocked
                with pytest.raises(FireflyWriteBlockedError) as patch_exc:
                    await client._get_client().patch(
                        f"{client.base_url}/api/v1/transactions/42?secret=abc",
                        headers=client.headers,
                        json={"group_title": "Patched"},
                    )
                assert patch_exc.value.method == "PATCH"

            # None of the mutating calls reached transport
            assert seen_requests == [("GET", "/api/v1/about")]

            # Dry-run logs method, path, and payload, never token/Authorization/query params
            assert "POST http://mock-firefly/api/v1/transactions" in caplog.text
            assert "Test Milk" in caplog.text
            assert "Edited" in caplog.text
            assert "super-secret-firefly-token" not in caplog.text
            assert "Authorization" not in caplog.text
            assert "secret=abc" not in caplog.text

            # Unlock writes -> mutations proceed
            guard.set_writes_enabled(True)
            await client.create_transaction({"transactions": [{"description": "Unlocked Milk"}]})
            await client.update_transaction(42, {"transactions": [{"description": "Unlocked Edit"}]})
            await client.delete_transaction(42)
            assert seen_requests == [
                ("GET", "/api/v1/about"),
                ("POST", "/api/v1/transactions"),
                ("PUT", "/api/v1/transactions/42"),
                ("DELETE", "/api/v1/transactions/42"),
            ]
        finally:
            await client.aclose()

    asyncio.run(_run())


def test_fastapi_returns_403_json_when_firefly_write_is_blocked(monkeypatch):
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.pool import StaticPool
    from sqlmodel import SQLModel, Session

    from app.core.config import settings
    from app.core.database import get_session
    from app.core.environment import firefly_write_guard
    from app.main import app
    from app.services.firefly import firefly_client

    test_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(test_engine)

    def override_get_session():
        with Session(test_engine) as session:
            yield session

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/api/v1/tags":
            return httpx.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})
        raise AssertionError(f"Unexpected mutating request {request.method} {request.url}")

    monkeypatch.setattr(settings, "APP_ENV", "dev")
    firefly_write_guard.reset()
    original_client = firefly_client._client
    temp_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    firefly_client._client = temp_client
    firefly_client._attach_write_guard(temp_client)
    app.dependency_overrides[get_session] = override_get_session

    try:
        client = TestClient(app)
        response = client.post("/api/v1/tags/", json={"name": "BlockedTag"})
        assert response.status_code == 403
        body = response.json()
        assert body["code"] == "FIREFLY_READ_ONLY"
        assert body["method"] == "POST"
        assert body["path"] == "/api/v1/tags"
        assert "DEV read-only mode" in body["detail"]
    finally:
        app.dependency_overrides.clear()
        firefly_write_guard.reset()
        asyncio.run(temp_client.aclose())
        firefly_client._client = original_client
        test_engine.dispose()


def test_firefly_sync_job_handles_write_blocked_error_cleanly(monkeypatch):
    from unittest.mock import AsyncMock

    from app.core.config import settings
    from app.core.environment import firefly_write_guard
    from app.services import firefly_sync_jobs
    from app.services.firefly import firefly_client

    monkeypatch.setattr(settings, "APP_ENV", "dev")
    firefly_write_guard.reset()

    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"Mutating Firefly request should have been blocked: {request.method}")

    original_client = firefly_client._client
    temp_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    firefly_client._client = temp_client
    firefly_client._attach_write_guard(temp_client)

    monkeypatch.setattr(
        firefly_client,
        "get_transaction_by_id",
        AsyncMock(
            return_value={
                "id": "42",
                "attributes": {
                    "group_title": "Groceries",
                    "transactions": [
                        {
                            "transaction_journal_id": "1001",
                            "description": "Old Item",
                            "category_name": "Food",
                            "tags": [],
                        }
                    ],
                },
            }
        ),
    )

    async def _run() -> None:
        try:
            matched, skipped, failure = await firefly_sync_jobs._rewrite_single_firefly_transaction(
                ff_tx_id=42,
                target_jids={1001},
                ff_description="New Item",
                category_name="Food",
                expanded_tag_names=["Bio"],
            )
            assert matched == []
            assert skipped == []
            assert failure is not None
            assert failure.firefly_transaction_id == 42
            assert "DEV read-only mode" in failure.error
        finally:
            firefly_write_guard.reset()
            await temp_client.aclose()
            firefly_client._client = original_client

    asyncio.run(_run())


def test_environment_api_in_prod_is_instant_and_rejects_toggle(monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.core.environment import firefly_write_guard
    from app.main import app
    from app.services.firefly import firefly_client

    async def fail_if_called():
        raise AssertionError("GET /api/v1/environment must not call Firefly III")

    monkeypatch.setattr(settings, "APP_ENV", "prod")
    monkeypatch.setattr(settings, "DEV_FIREFLY_WRITE_TTL_MINUTES", 15)
    monkeypatch.setattr(firefly_client, "get_about", fail_if_called)
    firefly_write_guard.reset()

    try:
        client = TestClient(app)
        resp = client.get("/api/v1/environment")
        assert resp.status_code == 200
        assert resp.json() == {
            "app_env": "prod",
            "firefly_writes_enabled": True,
            "firefly_writes_expires_at": None,
            "auto_relock_minutes": 15,
        }

        for enabled in (True, False):
            toggle_resp = client.put(
                "/api/v1/environment/firefly-writes",
                json={"enabled": enabled},
            )
            assert toggle_resp.status_code == 403
            assert "APP_ENV=dev" in toggle_resp.json()["detail"]
    finally:
        firefly_write_guard.reset()


def test_environment_api_in_dev_toggles_writes_and_reflects_status(monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.core.environment import firefly_write_guard
    from app.main import app

    monkeypatch.setattr(settings, "APP_ENV", "dev")
    monkeypatch.setattr(settings, "DEV_FIREFLY_WRITE_TTL_MINUTES", 15)
    firefly_write_guard.reset()

    try:
        client = TestClient(app)
        initial_resp = client.get("/api/v1/environment")
        assert initial_resp.status_code == 200
        assert initial_resp.json() == {
            "app_env": "dev",
            "firefly_writes_enabled": False,
            "firefly_writes_expires_at": None,
            "auto_relock_minutes": 15,
        }

        unlock_resp = client.put(
            "/api/v1/environment/firefly-writes",
            json={"enabled": True},
        )
        assert unlock_resp.status_code == 200
        unlock_data = unlock_resp.json()
        assert unlock_data["app_env"] == "dev"
        assert unlock_data["firefly_writes_enabled"] is True
        assert unlock_data["auto_relock_minutes"] == 15
        assert unlock_data["firefly_writes_expires_at"] is not None
        expires_at = datetime.fromisoformat(unlock_data["firefly_writes_expires_at"])
        assert expires_at > datetime.now(timezone.utc)

        status_resp = client.get("/api/v1/environment")
        assert status_resp.status_code == 200
        assert status_resp.json() == unlock_data

        lock_resp = client.put(
            "/api/v1/environment/firefly-writes",
            json={"enabled": False},
        )
        assert lock_resp.status_code == 200
        assert lock_resp.json() == {
            "app_env": "dev",
            "firefly_writes_enabled": False,
            "firefly_writes_expires_at": None,
            "auto_relock_minutes": 15,
        }
    finally:
        firefly_write_guard.reset()


def _prepare_downgraded_file_db(db_path):
    from pathlib import Path
    import sqlite3

    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory
    from sqlalchemy import create_engine

    from app.core.database import configure_sqlite_pragmas
    from app.main import run_db_migrations

    eng = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    configure_sqlite_pragmas(eng, foreign_keys=True)
    run_db_migrations(eng)
    eng.dispose()

    # Write a row while in WAL mode to verify WAL-safe backup preserves live data
    with sqlite3.connect(str(db_path)) as conn:
        conn.execute(
            "INSERT INTO company (name, business_types, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
            ("Test Supermarket", "[]"),
        )
        conn.commit()

    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "migrations"))
    alembic_cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")

    script_dir = ScriptDirectory.from_config(alembic_cfg)
    expected_head = script_dir.get_current_head()
    down_rev = script_dir.get_revision(expected_head).down_revision
    prev_rev = down_rev[0] if isinstance(down_rev, tuple) else down_rev

    command.downgrade(alembic_cfg, prev_rev)
    return expected_head, prev_rev


def test_run_db_migrations_creates_wal_backup_before_pending_prod_upgrade_and_skips_at_head(
    tmp_path, monkeypatch
):
    import sqlite3

    from sqlalchemy import create_engine

    from app.core.config import settings
    from app.core.database import configure_sqlite_pragmas
    from app.main import run_db_migrations

    db_path = tmp_path / "companion.db"
    expected_head, prev_rev = _prepare_downgraded_file_db(db_path)

    monkeypatch.setattr(settings, "APP_ENV", "prod")
    eng = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    configure_sqlite_pragmas(eng, foreign_keys=True)

    try:
        run_db_migrations(eng)

        backups_dir = tmp_path / "backups"
        assert backups_dir.is_dir()
        backups = list(backups_dir.glob(f"companion-*-pre-{prev_rev}.db"))
        assert len(backups) == 1

        # Verify backup contains pre-migration row and pre-migration Alembic revision
        with sqlite3.connect(str(backups[0])) as bconn:
            rev = bconn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            assert rev == prev_rev
            row = bconn.execute("SELECT name FROM company WHERE name = ?", ("Test Supermarket",)).fetchone()
            assert row == ("Test Supermarket",)

        # Verify live DB upgraded to head
        with sqlite3.connect(str(db_path)) as lconn:
            live_rev = lconn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            assert live_rev == expected_head

        # Second run at head creates no extra backup
        run_db_migrations(eng)
        assert len(list(backups_dir.glob("companion-*.db"))) == 1
    finally:
        eng.dispose()


def test_run_db_migrations_skips_backup_in_dev_mode(tmp_path, monkeypatch):
    import sqlite3

    from sqlalchemy import create_engine

    from app.core.config import settings
    from app.core.database import configure_sqlite_pragmas
    from app.main import run_db_migrations

    db_path = tmp_path / "companion.db"
    expected_head, _ = _prepare_downgraded_file_db(db_path)

    monkeypatch.setattr(settings, "APP_ENV", "dev")
    eng = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    configure_sqlite_pragmas(eng, foreign_keys=True)

    try:
        run_db_migrations(eng)
        assert not (tmp_path / "backups").exists()
        with sqlite3.connect(str(db_path)) as lconn:
            live_rev = lconn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            assert live_rev == expected_head
    finally:
        eng.dispose()


def test_run_db_migrations_prunes_backups_to_max_ten(tmp_path, monkeypatch):
    import os
    import time

    from sqlalchemy import create_engine

    from app.core.config import settings
    from app.core.database import configure_sqlite_pragmas
    from app.main import run_db_migrations

    db_path = tmp_path / "companion.db"
    _, prev_rev = _prepare_downgraded_file_db(db_path)

    backups_dir = tmp_path / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    base_ts = time.time() - 1000
    old_names = []
    for idx in range(12):
        fname = f"companion-20260101T0000{idx:02d}Z-pre-0001.db"
        p = backups_dir / fname
        p.write_bytes(b"old")
        os.utime(p, (base_ts + idx * 10, base_ts + idx * 10))
        old_names.append(fname)

    monkeypatch.setattr(settings, "APP_ENV", "prod")
    eng = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    configure_sqlite_pragmas(eng, foreign_keys=True)

    try:
        run_db_migrations(eng)
        remaining = sorted(p.name for p in backups_dir.glob("companion-*.db"))
        assert len(remaining) == 10
        # The 3 oldest seeded files must have been pruned
        for pruned_name in old_names[:3]:
            assert pruned_name not in remaining
        # The 9 newer seeded files + the newly created backup must remain
        for kept_name in old_names[3:]:
            assert kept_name in remaining
        assert any(f"pre-{prev_rev}.db" in name for name in remaining)
    finally:
        eng.dispose()


def test_run_db_migrations_aborts_upgrade_when_backup_fails(tmp_path, monkeypatch):
    import sqlite3

    from sqlalchemy import create_engine

    from app import main as app_main
    from app.core.config import settings
    from app.core.database import configure_sqlite_pragmas

    db_path = tmp_path / "companion.db"
    _, prev_rev = _prepare_downgraded_file_db(db_path)

    def fail_backup(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(settings, "APP_ENV", "prod")
    monkeypatch.setattr(app_main, "_create_sqlite_pre_migration_backup", fail_backup)
    eng = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False},
    )
    configure_sqlite_pragmas(eng, foreign_keys=True)

    try:
        with pytest.raises(OSError, match="disk full"):
            app_main.run_db_migrations(eng)

        with sqlite3.connect(str(db_path)) as lconn:
            live_rev = lconn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            assert live_rev == prev_rev
    finally:
        eng.dispose()


def test_workflows_meal_voucher_split_returns_403_when_firefly_write_is_blocked(monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.core.environment import firefly_write_guard
    from app.main import app
    from app.services.firefly import firefly_client

    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError(f"Unexpected mutating request {request.method} {request.url}")

    monkeypatch.setattr(settings, "APP_ENV", "dev")
    firefly_write_guard.reset()
    original_client = firefly_client._client
    temp_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    firefly_client._client = temp_client
    firefly_client._attach_write_guard(temp_client)

    try:
        client = TestClient(app)
        response = client.post(
            "/api/v1/workflows/meal-voucher-split",
            json={
                "purchase_date": "2026-12-18",
                "destination_account_id": 10,
                "destination_account_name": "Supermarket",
                "ticket_account_id": 20,
                "ticket_count": 2,
                "ticket_unit_value": 5.16,
                "card_account_id": 30,
                "total_amount": 25.00,
                "description": "Weekly Groceries",
            },
        )
        assert response.status_code == 403
        body = response.json()
        assert body["code"] == "FIREFLY_READ_ONLY"
        assert body["method"] == "POST"
        assert body["path"] == "/api/v1/transactions"
        assert "DEV read-only mode" in body["detail"]
    finally:
        firefly_write_guard.reset()
        asyncio.run(temp_client.aclose())
        firefly_client._client = original_client

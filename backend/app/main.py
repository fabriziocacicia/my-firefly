import logging
import os
import re
import sqlite3
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import inspect

from app.api.router import api_router
from app.core.config import settings
from app.core.database import create_db_and_tables, engine, auto_migrate_sqlite_columns
from app.core.environment import FireflyWriteBlockedError
from app.core.logging_config import configure_logging
from app.core.version import APP_VERSION
from app.services.firefly import firefly_client
from app.services.firefly_sync_jobs import (
    mark_interrupted_sync_jobs_failed,
    shutdown_firefly_sync_jobs,
)

configure_logging(settings.LOG_LEVEL)
logger = logging.getLogger(__name__)
MAX_PRE_MIGRATION_BACKUPS = 10


def _create_sqlite_pre_migration_backup(
    db_path: Path,
    current_rev: str,
    max_backups: int = MAX_PRE_MIGRATION_BACKUPS,
) -> Path:
    """Create an atomic WAL-safe SQLite backup before running pending migrations."""
    backups_dir = db_path.parent / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)

    rev_label = re.sub(r"[^A-Za-z0-9_.-]+", "_", current_rev.strip()) or "unversioned"
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    filename = f"companion-{timestamp}-pre-{rev_label}.db"
    backup_path = backups_dir / filename
    tmp_path = backups_dir / f".{filename}.tmp"

    try:
        src_conn: Optional[sqlite3.Connection] = None
        dst_conn: Optional[sqlite3.Connection] = None
        try:
            src_conn = sqlite3.connect(str(db_path), timeout=5.0)
            dst_conn = sqlite3.connect(str(tmp_path), timeout=5.0)
            src_conn.backup(dst_conn)
        finally:
            if dst_conn is not None:
                dst_conn.close()
            if src_conn is not None:
                src_conn.close()

        os.replace(tmp_path, backup_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    existing_backups = sorted(
        backups_dir.glob("companion-*.db"),
        key=lambda p: (p.stat().st_mtime_ns, p.name),
        reverse=True,
    )
    for stale_backup in existing_backups[max_backups:]:
        stale_backup.unlink(missing_ok=True)

    logger.info("Created pre-migration SQLite backup at %s", backup_path)
    return backup_path


def run_db_migrations(
    target_engine=engine,
    backup_before_upgrade: Optional[bool] = None,
) -> None:
    backend_dir = Path(__file__).resolve().parents[1]
    alembic_cfg = Config(str(backend_dir / "alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(backend_dir / "migrations"))
    alembic_cfg.set_main_option(
        "sqlalchemy.url", target_engine.url.render_as_string(hide_password=False)
    )

    inspector = inspect(target_engine)
    has_receipt = inspector.has_table("receipt")
    has_alembic = inspector.has_table("alembic_version")
    is_memory = target_engine.url.database in (None, "", ":memory:")

    if not has_receipt:
        create_db_and_tables(target_engine)
        if is_memory:
            with target_engine.connect() as connection:
                alembic_cfg.attributes["connection"] = connection
                command.stamp(alembic_cfg, "head")
        else:
            command.stamp(alembic_cfg, "head")
        return

    if is_memory:
        with target_engine.connect() as connection:
            alembic_cfg.attributes["connection"] = connection
            if not has_alembic:
                command.stamp(alembic_cfg, "0001_pre_workbench_baseline")
            command.upgrade(alembic_cfg, "head")
        auto_migrate_sqlite_columns(target_engine)
        return

    should_backup = (
        settings.APP_ENV == "prod"
        if backup_before_upgrade is None
        else backup_before_upgrade
    )
    if should_backup and target_engine.url.drivername.startswith("sqlite"):
        script_heads = set(ScriptDirectory.from_config(alembic_cfg).get_heads())
        with target_engine.connect() as connection:
            current_heads = (
                set(MigrationContext.configure(connection).get_current_heads())
                if has_alembic
                else set()
            )
        if current_heads != script_heads:
            rev_label = "_".join(sorted(current_heads)) if current_heads else "unversioned"
            db_path = Path(str(target_engine.url.database)).resolve()
            _create_sqlite_pre_migration_backup(db_path, rev_label)

    if not has_alembic:
        command.stamp(alembic_cfg, "0001_pre_workbench_baseline")
    command.upgrade(alembic_cfg, "head")
    auto_migrate_sqlite_columns(target_engine)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize and migrate SQLite schema on startup
    run_db_migrations(engine)
    mark_interrupted_sync_jobs_failed(engine)
    yield
    await shutdown_firefly_sync_jobs(engine)
    await firefly_client.aclose()


app = FastAPI(
    title=settings.PROJECT_NAME,
    version=APP_VERSION,
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    lifespan=lifespan
)

# Set up CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# API routes
app.include_router(api_router, prefix=settings.API_V1_STR)


@app.exception_handler(FireflyWriteBlockedError)
async def handle_firefly_write_blocked(
    _request: Request, exc: FireflyWriteBlockedError
) -> JSONResponse:
    return JSONResponse(
        status_code=403,
        content={
            "detail": exc.message,
            "code": "FIREFLY_READ_ONLY",
            "method": exc.method,
            "path": exc.path,
        },
    )


@app.get("/health")
def health_check():
    return {"status": "ok", "app": settings.PROJECT_NAME, "version": APP_VERSION}


# If frontend production build exists, serve it
frontend_dist = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist"))
if os.path.exists(frontend_dist):
    app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="static")

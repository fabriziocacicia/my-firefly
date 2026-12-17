#!/usr/bin/env python3
"""Clone production companion SQLite DB (WAL-safe) and receipts into dev."""

from __future__ import annotations

import argparse
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

DEFAULT_DB_NAME = "companion.db"


@dataclass(frozen=True)
class RefreshResult:
    prod_db: Path
    dev_db: Path
    db_bytes: int
    receipts_mode: str


def parse_dotenv_value(env_file: Path, key: str) -> Optional[str]:
    """Read an unexported KEY=value entry from a .env file without mutating os.environ."""
    if not env_file.is_file():
        return None

    for raw_line in env_file.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        if "=" not in line:
            continue

        entry_key, raw_val = line.split("=", 1)
        if entry_key.strip() != key:
            continue

        value = raw_val.strip()
        if value and value[0] in {"'", '"'}:
            quote = value[0]
            end_idx = value.find(quote, 1)
            if end_idx != -1:
                return value[1:end_idx]
        if " #" in value:
            value = value.split(" #", 1)[0].strip()
        return value

    return None


def resolve_prod_data_dir(
    cli_prod_data: Optional[Path],
    repo_root: Path,
    environ: Mapping[str, str] = os.environ,
) -> Path:
    """Resolve prod data directory from CLI flag, environment variable, or .env."""
    if cli_prod_data is not None:
        return cli_prod_data

    env_val = environ.get("PROD_DATA_DIR", "").strip()
    if env_val:
        return Path(env_val)

    dotenv_val = parse_dotenv_value(repo_root / ".env", "PROD_DATA_DIR")
    if dotenv_val:
        return Path(dotenv_val)

    raise ValueError(
        "PROD_DATA_DIR is not set. Pass --prod-data <path>, export PROD_DATA_DIR, "
        "or set PROD_DATA_DIR in .env."
    )


def validate_disjoint_paths(
    prod_data: Path,
    dev_data: Path,
    db_name: str = DEFAULT_DB_NAME,
) -> tuple[Path, Path]:
    """Resolve prod/dev DB paths and reject overlapping directories or missing prod DB."""
    resolved_prod_data = prod_data.expanduser().resolve()
    resolved_dev_data = dev_data.expanduser().resolve()
    resolved_prod_db = (resolved_prod_data / db_name).resolve()
    resolved_dev_db = (resolved_dev_data / db_name).resolve()

    if resolved_prod_data == resolved_dev_data or resolved_prod_db == resolved_dev_db:
        raise ValueError(
            f"Refusing to refresh: prod and dev paths are not disjoint ({resolved_prod_data})."
        )

    if not resolved_prod_db.is_file():
        raise FileNotFoundError(f"Production SQLite database not found: {resolved_prod_db}")

    return resolved_prod_db, resolved_dev_db


def backup_sqlite_database(prod_db: Path, dev_db: Path) -> int:
    """Create a WAL-safe atomic SQLite snapshot from prod_db to dev_db."""
    dev_db.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{dev_db.name}.", suffix=".tmp", dir=str(dev_db.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    src_conn: Optional[sqlite3.Connection] = None
    dst_conn: Optional[sqlite3.Connection] = None
    try:
        src_conn = sqlite3.connect(str(prod_db), timeout=5.0)
        dst_conn = sqlite3.connect(str(tmp_path), timeout=5.0)
        src_conn.backup(dst_conn)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise
    finally:
        if dst_conn is not None:
            dst_conn.close()
        if src_conn is not None:
            src_conn.close()

    os.replace(tmp_path, dev_db)

    for sidecar_suffix in ("-wal", "-shm"):
        sidecar = Path(f"{dev_db}{sidecar_suffix}")
        sidecar.unlink(missing_ok=True)

    return dev_db.stat().st_size


def clone_receipts_dir(
    prod_receipts: Path,
    dev_receipts: Path,
    platform: Optional[str] = None,
    run_cmd=subprocess.run,
) -> str:
    """Clone prod receipts into dev receipts using APFS CoW on macOS with copy fallback."""
    if not prod_receipts.is_dir():
        return "skipped"

    dev_receipts.parent.mkdir(parents=True, exist_ok=True)
    preserve_gitkeep = (dev_receipts / ".gitkeep").exists()

    stage_root = Path(tempfile.mkdtemp(prefix=".receipts-stage-", dir=str(dev_receipts.parent)))
    stage_receipts = stage_root / "receipts"
    old_backup = stage_root / "old-receipts"
    mode = "copy"

    try:
        target_platform = platform or sys.platform
        cloned = False
        if target_platform == "darwin":
            proc = run_cmd(
                ["cp", "-cR", str(prod_receipts), str(stage_receipts)],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode == 0 and stage_receipts.is_dir():
                cloned = True
                mode = "apfs"
            else:
                shutil.rmtree(stage_receipts, ignore_errors=True)

        if not cloned:
            shutil.copytree(prod_receipts, stage_receipts, symlinks=False)
            mode = "copy"

        if preserve_gitkeep and not (stage_receipts / ".gitkeep").exists():
            (stage_receipts / ".gitkeep").touch()

        if dev_receipts.exists():
            os.replace(dev_receipts, old_backup)
        os.replace(stage_receipts, dev_receipts)
    finally:
        shutil.rmtree(stage_root, ignore_errors=True)

    return mode


def refresh_dev_from_prod(
    prod_data: Path,
    dev_data: Path,
    db_name: str = DEFAULT_DB_NAME,
    include_receipts: bool = True,
    platform: Optional[str] = None,
    run_cmd=subprocess.run,
) -> RefreshResult:
    """Snapshot production SQLite DB (and optionally receipts) into an isolated dev directory."""
    prod_db, dev_db = validate_disjoint_paths(prod_data, dev_data, db_name=db_name)
    db_bytes = backup_sqlite_database(prod_db, dev_db)

    if include_receipts:
        receipts_mode = clone_receipts_dir(
            prod_db.parent / "receipts",
            dev_db.parent / "receipts",
            platform=platform,
            run_cmd=run_cmd,
        )
    else:
        receipts_mode = "skipped"

    return RefreshResult(
        prod_db=prod_db,
        dev_db=dev_db,
        db_bytes=db_bytes,
        receipts_mode=receipts_mode,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Safely clone production SQLite DB and receipts into the dev environment."
    )
    parser.add_argument(
        "--prod-data",
        type=Path,
        default=None,
        help="Path to production data directory (overrides PROD_DATA_DIR env/.env).",
    )
    parser.add_argument(
        "--dev-data",
        type=Path,
        default=None,
        help="Path to dev data directory (defaults to <repo_root>/data).",
    )
    parser.add_argument(
        "--db-name",
        default=DEFAULT_DB_NAME,
        help=f"SQLite database filename (default: {DEFAULT_DB_NAME}).",
    )
    parser.add_argument(
        "--no-receipts",
        action="store_true",
        help="Skip cloning the receipts attachment directory.",
    )
    return parser


def main(
    argv: Optional[Sequence[str]] = None,
    repo_root: Optional[Path] = None,
) -> int:
    resolved_root = repo_root or Path(__file__).resolve().parents[1]
    args = build_parser().parse_args(argv)

    try:
        prod_data = resolve_prod_data_dir(args.prod_data, resolved_root)
        if not prod_data.is_absolute():
            prod_data = resolved_root / prod_data
        dev_data = args.dev_data if args.dev_data is not None else resolved_root / "data"
        if not dev_data.is_absolute():
            dev_data = resolved_root / dev_data

        result = refresh_dev_from_prod(
            prod_data=prod_data,
            dev_data=dev_data,
            db_name=args.db_name,
            include_receipts=not args.no_receipts,
        )
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    receipts_label = {
        "apfs": "APFS clone (cp -cR)",
        "copy": "standard copy",
        "skipped": "skipped",
    }.get(result.receipts_mode, result.receipts_mode)

    print(f"Snapshot complete: {result.prod_db} -> {result.dev_db} ({result.db_bytes} bytes)")
    print(f"Receipts: {receipts_label}")
    print("If the dev backend container is already running, restart it: docker compose restart backend")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

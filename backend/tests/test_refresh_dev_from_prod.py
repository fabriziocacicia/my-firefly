import importlib.util
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "refresh_dev_from_prod.py"


def _load_module():
    if not SCRIPT_PATH.exists():
        raise FileNotFoundError(f"Missing script at {SCRIPT_PATH}")
    spec = importlib.util.spec_from_file_location("refresh_dev_from_prod", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise FileNotFoundError(f"Cannot load {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_wal_live_snapshot_copies_data_and_removes_stale_dev_wal_files(tmp_path):
    mod = _load_module()
    prod_data = tmp_path / "prod_data"
    dev_data = tmp_path / "dev_data"
    prod_data.mkdir()
    dev_data.mkdir()

    prod_db = prod_data / "companion.db"
    conn = sqlite3.connect(str(prod_db))
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)")
        conn.execute("INSERT INTO items (name) VALUES ('milk'), ('bread')")
        conn.commit()
        # Keep an open connection with uncommitted-to-main-file WAL activity while backing up
        conn.execute("INSERT INTO items (name) VALUES ('cheese')")
        conn.commit()

        (dev_data / "companion.db-wal").write_bytes(b"stale-wal")
        (dev_data / "companion.db-shm").write_bytes(b"stale-shm")

        result = mod.refresh_dev_from_prod(
            prod_data=prod_data,
            dev_data=dev_data,
            include_receipts=False,
        )
    finally:
        conn.close()

    assert result.prod_db == prod_db.resolve()
    assert result.dev_db == (dev_data / "companion.db").resolve()
    assert result.db_bytes > 0
    assert result.receipts_mode == "skipped"
    assert not (dev_data / "companion.db-wal").exists()
    assert not (dev_data / "companion.db-shm").exists()

    with sqlite3.connect(str(result.dev_db)) as dev_conn:
        rows = [r[0] for r in dev_conn.execute("SELECT name FROM items ORDER BY id").fetchall()]
        assert rows == ["milk", "bread", "cheese"]


def test_disjoint_path_guard_rejects_same_dir_symlink_and_missing_prod_db(tmp_path):
    mod = _load_module()
    prod_data = tmp_path / "prod_data"
    prod_data.mkdir()
    prod_db = prod_data / "companion.db"
    with sqlite3.connect(str(prod_db)) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    # Same directory
    with pytest.raises(ValueError, match="disjoint"):
        mod.refresh_dev_from_prod(prod_data=prod_data, dev_data=prod_data)

    # Symlink pointing to prod_data
    dev_link = tmp_path / "dev_link"
    dev_link.symlink_to(prod_data)
    with pytest.raises(ValueError, match="disjoint"):
        mod.refresh_dev_from_prod(prod_data=prod_data, dev_data=dev_link)

    # Missing prod DB
    empty_prod = tmp_path / "empty_prod"
    empty_prod.mkdir()
    dev_data = tmp_path / "dev_data"
    with pytest.raises(FileNotFoundError):
        mod.refresh_dev_from_prod(prod_data=empty_prod, dev_data=dev_data)


def test_receipts_cloning_preserves_gitkeep_and_isolates_dev_from_prod(tmp_path):
    mod = _load_module()
    prod_data = tmp_path / "prod_data"
    dev_data = tmp_path / "dev_data"
    (prod_data / "receipts" / "2026").mkdir(parents=True)
    (dev_data / "receipts").mkdir(parents=True)

    with sqlite3.connect(str(prod_data / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    prod_receipt = prod_data / "receipts" / "2026" / "r1.jpg"
    prod_receipt.write_bytes(b"real-prod-jpeg")
    (dev_data / "receipts" / ".gitkeep").write_text("", encoding="utf-8")
    (dev_data / "receipts" / "old.jpg").write_bytes(b"stale-dev-jpeg")

    result = mod.refresh_dev_from_prod(prod_data=prod_data, dev_data=dev_data)

    dev_receipt = dev_data / "receipts" / "2026" / "r1.jpg"
    assert dev_receipt.read_bytes() == b"real-prod-jpeg"
    assert (dev_data / "receipts" / ".gitkeep").exists()
    assert not (dev_data / "receipts" / "old.jpg").exists()
    assert result.receipts_mode in {"apfs", "copy"}

    # Mutating/deleting dev receipt must never affect prod receipt
    dev_receipt.unlink()
    assert prod_receipt.read_bytes() == b"real-prod-jpeg"


def test_no_receipts_flag_skips_receipts_cloning(tmp_path):
    mod = _load_module()
    prod_data = tmp_path / "prod_data"
    dev_data = tmp_path / "dev_data"
    (prod_data / "receipts").mkdir(parents=True)
    (dev_data / "receipts").mkdir(parents=True)

    with sqlite3.connect(str(prod_data / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    (prod_data / "receipts" / "prod_only.jpg").write_bytes(b"prod")
    keep_me = dev_data / "receipts" / "keep-me.jpg"
    keep_me.write_bytes(b"keep")

    result = mod.refresh_dev_from_prod(
        prod_data=prod_data,
        dev_data=dev_data,
        include_receipts=False,
    )

    assert result.receipts_mode == "skipped"
    assert keep_me.read_bytes() == b"keep"
    assert not (dev_data / "receipts" / "prod_only.jpg").exists()


def test_apfs_clone_fallback_to_standard_copy_when_cp_fails(tmp_path):
    mod = _load_module()
    prod_receipts = tmp_path / "prod_data" / "receipts"
    dev_receipts = tmp_path / "dev_data" / "receipts"
    (prod_receipts / "sub").mkdir(parents=True)
    dev_receipts.mkdir(parents=True)
    (prod_receipts / "sub" / "a.png").write_bytes(b"png-data")

    called_cmds = []

    def failing_cp(cmd, **kwargs):
        called_cmds.append(cmd)
        # Simulate cp -cR writing a partial target before failing
        dst = Path(cmd[-1])
        dst.mkdir(parents=True, exist_ok=True)
        (dst / "partial.tmp").write_bytes(b"partial")
        return subprocess.CompletedProcess(cmd, returncode=1, stdout="", stderr="cross-device")

    mode = mod.clone_receipts_dir(
        prod_receipts=prod_receipts,
        dev_receipts=dev_receipts,
        platform="darwin",
        run_cmd=failing_cp,
    )

    assert mode == "copy"
    assert len(called_cmds) == 1
    assert called_cmds[0][:2] == ["cp", "-cRL"]
    assert (dev_receipts / "sub" / "a.png").read_bytes() == b"png-data"
    assert not (dev_receipts / "partial.tmp").exists()


def test_disjoint_path_guard_rejects_nested_prod_and_dev_directories(tmp_path):
    mod = _load_module()
    outer = tmp_path / "outer"
    inner = outer / "nested"
    inner.mkdir(parents=True)
    with sqlite3.connect(str(outer / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()
    with sqlite3.connect(str(inner / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    # dev inside prod
    with pytest.raises(ValueError, match="disjoint"):
        mod.refresh_dev_from_prod(prod_data=outer, dev_data=inner)

    # prod inside dev
    with pytest.raises(ValueError, match="disjoint"):
        mod.refresh_dev_from_prod(prod_data=inner, dev_data=outer)


def test_symlinked_prod_receipts_and_broken_dev_symlink_are_cloned_safely(tmp_path):
    mod = _load_module()
    real_receipts = tmp_path / "real_receipts"
    (real_receipts / "2026").mkdir(parents=True)
    prod_img = real_receipts / "2026" / "r1.jpg"
    prod_img.write_bytes(b"prod-bytes")

    prod_data = tmp_path / "prod_data"
    dev_data = tmp_path / "dev_data"
    prod_data.mkdir()
    dev_data.mkdir()
    with sqlite3.connect(str(prod_data / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    # prod/receipts is a symlink to real_receipts; dev/receipts is a broken symlink
    (prod_data / "receipts").symlink_to(real_receipts)
    (dev_data / "receipts").symlink_to(tmp_path / "nonexistent_target")

    result = mod.refresh_dev_from_prod(prod_data=prod_data, dev_data=dev_data)

    dev_receipts = dev_data / "receipts"
    assert not dev_receipts.is_symlink()
    assert dev_receipts.is_dir()
    assert (dev_receipts / "2026" / "r1.jpg").read_bytes() == b"prod-bytes"
    assert result.receipts_mode in {"apfs", "copy"}

    # Writing/deleting inside dev/receipts must not touch real_receipts
    (dev_receipts / ".gitkeep").write_text("dev-only", encoding="utf-8")
    assert not (real_receipts / ".gitkeep").exists()
    (dev_receipts / "2026" / "r1.jpg").unlink()
    assert prod_img.read_bytes() == b"prod-bytes"


def test_prod_data_dir_resolution_precedence_cli_env_dotenv(tmp_path, monkeypatch):
    mod = _load_module()
    repo_root = tmp_path / "repo"
    cwd_dir = tmp_path / "caller_cwd"
    repo_root.mkdir()
    cwd_dir.mkdir()
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))

    (repo_root / ".env").write_text(
        '# comment\nPROD_DATA_DIR="/first/path"\nPROD_DATA_DIR="~/prod/data" # override wins\n',
        encoding="utf-8",
    )

    # 1. CLI wins over env & .env (relative CLI resolves against cwd, not repo_root)
    assert (
        mod.resolve_prod_data_dir(
            Path("rel-prod"),
            repo_root,
            environ={"PROD_DATA_DIR": "/env/prod"},
            cwd=cwd_dir,
        )
        == cwd_dir / "rel-prod"
    )
    # 2. Env wins over .env
    assert (
        mod.resolve_prod_data_dir(
            None,
            repo_root,
            environ={"PROD_DATA_DIR": "~/env-prod"},
            cwd=cwd_dir,
        )
        == fake_home / "env-prod"
    )
    # 3. .env fallback expands tilde and uses last matching key
    assert (
        mod.resolve_prod_data_dir(None, repo_root, environ={}, cwd=cwd_dir)
        == fake_home / "prod" / "data"
    )

    # 4. Relative .env PROD_DATA_DIR resolves against repo_root
    (repo_root / ".env").write_text("PROD_DATA_DIR=../prod/data\n", encoding="utf-8")
    assert (
        mod.resolve_prod_data_dir(None, repo_root, environ={}, cwd=cwd_dir)
        == repo_root / "../prod/data"
    )

    # 5. Unset everywhere raises ValueError
    empty_repo = tmp_path / "empty_repo"
    empty_repo.mkdir()
    with pytest.raises(ValueError, match="PROD_DATA_DIR"):
        mod.resolve_prod_data_dir(None, empty_repo, environ={}, cwd=cwd_dir)


def test_cli_main_exit_codes_and_tilde_expansion(tmp_path, monkeypatch):
    mod = _load_module()
    fake_home = tmp_path / "home"
    prod_data = fake_home / "my-firefly-prod" / "data"
    repo_root = tmp_path / "dev_repo"
    prod_data.mkdir(parents=True)
    repo_root.mkdir()
    monkeypatch.setenv("HOME", str(fake_home))

    with sqlite3.connect(str(prod_data / "companion.db")) as conn:
        conn.execute("CREATE TABLE t (id INTEGER PRIMARY KEY)")
        conn.commit()

    (repo_root / ".env").write_text("PROD_DATA_DIR=~/my-firefly-prod/data\n", encoding="utf-8")

    assert (
        mod.main(
            ["--no-receipts"],
            repo_root=repo_root,
            cwd=tmp_path,
        )
        == 0
    )
    assert (repo_root / "data" / "companion.db").is_file()

    # Overlapping paths return exit code 1
    assert (
        mod.main(
            [
                "--prod-data",
                str(prod_data),
                "--dev-data",
                str(prod_data),
            ],
            repo_root=repo_root,
            cwd=tmp_path,
        )
        == 1
    )

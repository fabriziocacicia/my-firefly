"""Run the local CI checks without building Docker images."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable
from functools import partial
from pathlib import Path
from time import perf_counter

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
SUITES = {"backend", "frontend"}


def changed_paths() -> tuple[set[str], bool]:
    """Return local and branch changes, and whether a mainline base was available."""

    def git(*args: str) -> str:
        return os.fsdecode(subprocess.check_output(["git", *args], cwd=ROOT))

    # NUL separators preserve unusual filenames; count both sides of a move.
    status = git("status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all")
    paths = {entry[3:] for entry in status.split("\0") if entry}
    # Prefer origin/main so commits not yet pushed, even on local main, are checked.
    main_refs = ("refs/remotes/origin/main", "refs/heads/main")
    # for-each-ref also matches descendants such as main/topic.
    refs = git("for-each-ref", "--format=%(refname)", *main_refs).splitlines()
    ref = next((ref for ref in main_refs if ref in refs), None)
    if ref:
        base = subprocess.run(
            ["git", "merge-base", "--all", "HEAD", ref], cwd=ROOT, stdout=subprocess.PIPE
        )
        if base.returncode not in (0, 1):
            base.check_returncode()
        bases = base.stdout.decode().splitlines()
        if len(bases) == 1:
            diff = git("diff", "--name-only", "-z", "--no-renames", bases[0], "HEAD", "--")
            paths.update(path for path in diff.split("\0") if path)
            return paths, True
    print("WARNING: No unique merge base with main; only local changelog changes can be detected.")
    return paths, False


def changed_suites(paths: set[str], has_base: bool) -> set[str]:
    if not has_base:
        print("--changed: running both suites because the main base is unknown.")
        return SUITES
    suites = set()
    for path in sorted(paths):
        if path in {"README.md", "AGENTS.md", "CHANGELOG.md"} or path.startswith("docs/"):
            continue
        directory = path.partition("/")[0]
        if directory not in SUITES:
            print(f"--changed: running both suites for shared or unknown path {path!r}.")
            return SUITES
        suites.add(directory)
    if suites == SUITES:
        print("--changed: both backend and frontend changed.")
    return suites


def check_bun_lock() -> None:
    with tempfile.TemporaryDirectory() as directory:
        temp = Path(directory)
        for filename in ("package.json", "bun.lock"):
            shutil.copyfile(FRONTEND / filename, temp / filename)
        subprocess.run(["bun", "install", "--lockfile-only"], cwd=temp, check=True)
        if (temp / "bun.lock").read_bytes() != (FRONTEND / "bun.lock").read_bytes():
            raise ValueError(
                "frontend/bun.lock is stale. Run 'bun install --lockfile-only' in frontend/."
            )


def command(cwd: Path, *args: str, env: dict[str, str] | None = None) -> Callable[[], object]:
    return partial(subprocess.run, args, cwd=cwd, check=True, env=env)


def run_checks(steps: list[tuple[str, Callable[[], object] | None]], keep_going: bool) -> int:
    summary = []
    failed = False
    for name, check in steps:
        if check is None:
            summary.append(f"SKIP {name}")
            continue
        if failed and not keep_going:
            summary.append(f"SKIP {name} (earlier failure)")
            continue
        print(f"\n==> {name}", flush=True)
        start = perf_counter()
        try:
            check()
            status = "PASS"
        except (OSError, subprocess.CalledProcessError, ValueError) as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            failed = True
            status = "FAIL"
        summary.append(f"{status} {name} ({perf_counter() - start:.2f}s)")

    print("\nSummary", *summary, sep="\n")
    return int(failed)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="All modes check version sync and validate CHANGELOG.md if modified.",
    )
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--backend", action="store_true", help="Run only the backend suite.")
    scope.add_argument("--frontend", action="store_true", help="Run only the frontend suite.")
    scope.add_argument(
        "--changed", action="store_true", help="Select suites by branch and local changes."
    )
    parser.add_argument("--keep-going", action="store_true", help="Continue after failures.")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code != 0)

    try:
        paths, has_base = changed_paths()
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"FAIL Cannot determine Git changes: {exc}", file=sys.stderr)
        return 1

    suites = SUITES
    reason = "--changed: no matching changes"
    if args.changed:
        suites = changed_suites(paths, has_base)
    elif args.backend:
        suites, reason = {"backend"}, "--backend"
    elif args.frontend:
        suites, reason = {"frontend"}, "--frontend"

    steps: list[tuple[str, Callable[[], object] | None]] = [
        ("Version sync", command(ROOT, sys.executable, "scripts/check_version_sync.py")),
    ]
    if "CHANGELOG.md" in paths:
        extract = command(ROOT, sys.executable, "scripts/release_changelog.py", "extract")
        steps.append(("CHANGELOG.md", extract))
    else:
        note = "unchanged" if has_base else "no local changes; main unavailable"
        steps.append((f"CHANGELOG.md ({note})", None))
    if "backend" in suites:
        steps.append(("Backend: uv lock --check", command(BACKEND, "uv", "lock", "--check")))
        # Even with --keep-going, pytest must not repair a stale lockfile.
        env = {**os.environ, "UV_LOCKED": "1"}
        steps.append(("Backend: uv run pytest", command(BACKEND, "uv", "run", "pytest", env=env)))
    else:
        steps.append((f"Backend ({reason})", None))
    if "frontend" in suites:
        steps.append(("Frontend: bun.lock", check_bun_lock))
        steps.append(("Frontend: bun test", command(FRONTEND, "bun", "test")))
        build = command(FRONTEND, "bun", "--bun", "run", "build")
        steps.append(("Frontend: bun --bun run build", build))
    else:
        steps.append((f"Frontend ({reason})", None))
    return run_checks(steps, args.keep_going)


if __name__ == "__main__":
    raise SystemExit(main())

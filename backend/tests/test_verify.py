import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
VERSIONS_OK = "OK: All application manifests agree on version 1.0.0."


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "repo"
    for directory in ("scripts", "backend", "frontend"):
        (root / directory).mkdir(parents=True)
    for script in ("verify.py", "check_pr_policy.py", "check_version_sync.py", "release_changelog.py"):
        shutil.copy(SCRIPTS / script, root / "scripts")
    # Like the real repository, ignore the bytecode written when the policy imports its helpers.
    (root / ".gitignore").write_text("__pycache__/\n")
    (root / "CHANGELOG.md").write_text("## [Unreleased]\n\n## [v1.0.0]\n")
    (root / "backend/pyproject.toml").write_text('[project]\nversion = "1.0.0"\n')
    (root / "backend/uv.lock").write_text(
        '[[package]]\nname = "firefly-companion-backend"\nversion = "1.0.0"\n'
    )
    # The bun stub copies package.json over bun.lock, so an up-to-date lockfile matches it.
    for filename in ("package.json", "bun.lock"):
        (root / "frontend" / filename).write_bytes(b'{"version": "1.0.0"}\n')

    # Stand in for the package managers without recursively running this suite.
    for tool in ("bun", "uv"):
        path = tmp_path / tool
        path.write_text(
            '#!/bin/sh\nset -eu\n'
            f'echo "$PWD: {tool} $*"\n'
            'if [ "$*" = "install --lockfile-only" ]; then\n'
            '    test -f bun.lock && cp package.json bun.lock\n'
            'fi\n'
        )
        path.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    # On GitHub Actions the policy reports via annotations on stdout instead of stderr.
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    git(root, "init", "-b", "main")
    git(root, "config", "user.name", "Test")
    git(root, "config", "user.email", "test@example.invalid")
    git(root, "add", ".")
    git(root, "commit", "-m", "Release")
    return root


def verify(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, repo / "scripts/verify.py", *args],
        cwd=repo.parent,
        capture_output=True,
        text=True,
    )


def test_default_runs_both_suites_from_outside_repo_after_release(repo: Path):
    result = verify(repo)
    assert result.returncode == 0, result.stderr
    assert VERSIONS_OK in result.stdout
    assert f"{repo}/backend: uv lock --check" in result.stdout
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert f"{repo}/frontend: bun test" in result.stdout
    assert f"{repo}/frontend: bun --bun run build" in result.stdout
    assert re.search(r"PASS .* \(\d+\.\d+s\)", result.stdout)


@pytest.mark.parametrize("keep_going", [False, True])
def test_lock_drift_fails_without_rewriting_worktree(repo: Path, keep_going: bool):
    lock = repo / "frontend/bun.lock"
    lock.write_bytes(b"{}\r\n")
    args = ["--frontend"]
    if keep_going:
        args.append("--keep-going")

    result = verify(repo, *args)
    assert result.returncode == 1
    assert "FAIL" in result.stdout and "bun.lock" in result.stderr
    assert VERSIONS_OK in result.stdout and f"{repo}/backend: uv " not in result.stdout
    assert (f"{repo}/frontend: bun --bun run build" in result.stdout) == keep_going
    assert lock.read_bytes() == b"{}\r\n"


def test_changed_includes_branch_commits_but_not_newer_main_changes(repo: Path):
    git(repo, "switch", "-c", "topic")
    (repo / "frontend/ui.ts").touch()
    git(repo, "add", "frontend")
    git(repo, "commit", "-m", "Change UI")
    git(repo, "switch", "main")
    (repo / "CHANGELOG.md").write_text("## [Unreleased]\n")
    git(repo, "commit", "-am", "Another release")
    git(repo, "switch", "topic")
    (repo / "README.md").touch()

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/frontend: bun test" in result.stdout
    assert "SKIP Backend" in result.stdout and f"{repo}/backend: uv " not in result.stdout

    (repo / "backend/new file.py").touch()
    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert f"{repo}/frontend: bun test" in result.stdout


@pytest.mark.parametrize("state", ["unstaged", "staged", "committed"])
def test_changed_changelog_only_validates_notes_without_running_suites(repo: Path, state: str):
    git(repo, "switch", "-c", "topic")
    (repo / "CHANGELOG.md").write_text("## [Unreleased]\n\n### Added\n- New notes.\n\n## [v1.0.0]\n")
    if state != "unstaged":
        git(repo, "add", "CHANGELOG.md")
    if state == "committed":
        git(repo, "commit", "-m", "Update notes")

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert VERSIONS_OK in result.stdout and "PASS PR policy" in result.stdout
    assert "SKIP Backend" in result.stdout and "SKIP Frontend" in result.stdout
    assert f"{repo}/backend: uv " not in result.stdout
    assert f"{repo}/frontend: bun " not in result.stdout


def test_invalid_changed_changelog_fails_even_with_explicit_scope(repo: Path):
    (repo / "CHANGELOG.md").write_text("## [Unreleased]\n")
    result = verify(repo, "--backend", "--keep-going")
    assert result.returncode == 1
    assert "section is empty" in result.stderr and "FAIL" in result.stdout
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert f"{repo}/frontend: bun " not in result.stdout


def test_policy_compares_committed_branch_changes_with_the_merge_base(repo: Path):
    git(repo, "switch", "-c", "topic")
    (repo / "backend/pyproject.toml").write_text('[project]\nversion = "1.1.0"\n')
    git(repo, "commit", "-am", "Bump version by hand")

    result = verify(repo, "--keep-going")
    assert result.returncode == 1
    assert "backend/pyproject.toml: version changed from 1.0.0 to 1.1.0" in result.stderr


@pytest.mark.parametrize("missing_base", [False, True])
def test_changed_falls_back_to_both_suites_with_an_explanation(repo: Path, missing_base: bool):
    if missing_base:
        git(repo, "branch", "-m", "main/topic")
    else:
        (repo / "scripts/shared.py").touch()

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert f"{repo}/frontend: bun test" in result.stdout
    assert ("main" if missing_base else "scripts/shared.py") in result.stdout


def test_changed_uses_remote_main_and_ignores_generated_files(repo: Path):
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    git(repo, "branch", "-m", "topic")
    (repo / ".git/info/exclude").write_text("frontend/dist/\n")
    (repo / "frontend/dist").mkdir()
    (repo / "frontend/dist/index.html").touch()
    (repo / "backend/new.py").touch()

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert "SKIP Frontend" in result.stdout and f"{repo}/frontend: bun " not in result.stdout


def test_changed_includes_local_main_commits_not_yet_on_origin(repo: Path):
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    (repo / "backend/unpushed.py").touch()
    git(repo, "add", "backend")
    git(repo, "commit", "-m", "Unpushed backend change")

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert "SKIP Frontend" in result.stdout and f"{repo}/frontend: bun " not in result.stdout


def test_changed_selects_suite_of_a_file_moved_out_of_it(repo: Path):
    (repo / "backend/moved.py").write_text("VALUE = 1\n")
    git(repo, "add", "backend")
    git(repo, "commit", "-m", "Add module")
    git(repo, "switch", "-c", "topic")
    (repo / "docs").mkdir()
    git(repo, "mv", "backend/moved.py", "docs/moved.py")

    staged = verify(repo, "--changed")
    assert staged.returncode == 0, staged.stderr
    assert f"{repo}/backend: uv run --locked pytest" in staged.stdout
    assert "SKIP Frontend" in staged.stdout

    git(repo, "commit", "-m", "Move module to docs")

    result = verify(repo, "--changed")
    assert result.returncode == 0, result.stderr
    assert f"{repo}/backend: uv run --locked pytest" in result.stdout
    assert "SKIP Frontend" in result.stdout


def test_cli_help_and_conflicting_scopes_exit_cleanly(repo: Path):
    help_result = verify(repo, "--help")
    assert help_result.returncode == 0
    assert "--changed" in help_result.stdout

    conflict = verify(repo, "--backend", "--frontend")
    assert conflict.returncode == 1
    assert "not allowed with argument" in conflict.stderr

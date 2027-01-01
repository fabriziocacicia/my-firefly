import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
CHANGELOG = (
    "# Changelog\n\n"
    "## [Unreleased]\n\n"
    "## [v1.0.0] - 2026-01-01\n\n"
    "### Added\n"
    "- Initial release.\n"
)
NEW_ENTRY = "## [Unreleased]\n\n### Fixed\n- Prices round correctly.\n"
MANIFESTS = {
    "backend/pyproject.toml": '[project]\nname = "firefly-companion-backend"\nversion = "1.0.0"\n',
    "backend/uv.lock": (
        'version = 1\n\n[[package]]\nname = "firefly-companion-backend"\nversion = "1.0.0"\n\n'
        '[[package]]\nname = "httpx2"\nversion = "2.18.0"\n'
    ),
    "frontend/package.json": '{\n  "name": "frontend",\n  "version": "1.0.0"\n}\n',
}


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    for script in ("check_pr_policy.py", "check_version_sync.py", "release_changelog.py"):
        shutil.copy(SCRIPTS / script, root / "scripts")
    for path, text in {**MANIFESTS, "CHANGELOG.md": CHANGELOG}.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    git(root, "init", "-b", "main")
    git(root, "config", "user.name", "Test")
    git(root, "config", "user.email", "test@example.invalid")
    git(root, "add", ".")
    git(root, "commit", "-m", "Release")
    return root


def edit_changelog(repo: Path, old: str, new: str) -> None:
    path = repo / "CHANGELOG.md"
    text = path.read_text()
    assert old in text
    path.write_text(text.replace(old, new, 1))


def policy(
    repo: Path,
    title: str | None = None,
    *,
    draft: bool = False,
    labels: tuple[str, ...] = (),
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    args = [sys.executable, repo / "scripts/check_pr_policy.py", "--base", "main"]
    if title is not None:
        event = repo.parent / "event.json"
        pull_request = {"title": title, "draft": draft, "labels": [{"name": n} for n in labels]}
        event.write_text(json.dumps({"pull_request": pull_request}))
        args += ["--event", event]
    return subprocess.run(
        args, cwd=repo.parent, capture_output=True, text=True, env={**os.environ, **(env or {})}
    )


@pytest.mark.parametrize(
    "title",
    ["fix: round prices", "fix(receipts)!: drop legacy drafts", "docs(ux): plan the rethink (#123)"],
)
def test_conventional_titles_pass(repo: Path, title: str):
    edit_changelog(repo, "## [Unreleased]\n", NEW_ENTRY)
    result = policy(repo, title)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "title",
    [
        "Fix: round prices",
        "feature: add receipts",
        "fix:round prices",
        "fix(): round prices",
        "Round prices",
    ],
)
def test_non_conventional_titles_fail(repo: Path, title: str):
    edit_changelog(repo, "## [Unreleased]\n", NEW_ENTRY)
    result = policy(repo, title)
    assert result.returncode == 1
    assert "Conventional Commit" in result.stderr


@pytest.mark.parametrize("path", MANIFESTS)
def test_manual_version_edit_fails(repo: Path, path: str):
    manifest = repo / path
    manifest.write_text(manifest.read_text().replace('"1.0.0"', '"1.1.0"', 1))
    result = policy(repo)
    assert result.returncode == 1
    assert f"{path}: version changed from 1.0.0 to 1.1.0" in result.stderr


def test_manifest_changes_that_keep_the_version_pass(repo: Path):
    lock = repo / "backend/uv.lock"
    lock.write_text(lock.read_text().replace("2.18.0", "2.18.1"))
    result = policy(repo)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("old", "new", "message"),
    [
        ("## [Unreleased]\n", "## [Unreleased]\n\n### Security\n- Fix XSS.\n", "'### Security'"),
        ("## [Unreleased]\n", "## [Unreleased]\n\n- Uncategorized.\n", "under a ### Added"),
        ("## [Unreleased]\n", "## [Unreleased]\n\n#### Fixed\n- Deep.\n", "'#### Fixed'"),
        ("- Initial release.", "- First release.", "## [v1.0.0] - 2026-01-01"),
        (
            "## [Unreleased]\n",
            NEW_ENTRY + "\n## [v1.1.0] - 2026-02-01\n\n### Fixed\n- Hand-made.\n",
            "## [v1.1.0] - 2026-02-01",
        ),
        ("# Changelog\n", "# Changelog\n\nIntro.\n", "section is empty"),
    ],
)
def test_changelog_structure_violations_fail(repo: Path, old: str, new: str, message: str):
    edit_changelog(repo, old, new)
    result = policy(repo)
    assert result.returncode == 1
    assert message in result.stderr


def test_unchanged_empty_unreleased_section_is_valid(repo: Path):
    result = policy(repo, "chore: tidy up")
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    "title", ["feat: add receipts", "fix: round prices", "perf: faster sync", "refactor!: drop v1 API"]
)
def test_releasing_pr_without_changelog_entry_fails(repo: Path, title: str):
    result = policy(repo, title)
    assert result.returncode == 1
    assert "## [Unreleased]" in result.stderr
    offers_label = title.startswith(("fix:", "perf:"))
    assert ("skip-changelog" in result.stderr) == offers_label


def test_rewording_an_unreleased_entry_counts_as_changelog_update(repo: Path):
    edit_changelog(repo, "## [Unreleased]\n", NEW_ENTRY)
    git(repo, "commit", "-am", "Add entry")
    edit_changelog(repo, "round correctly", "round to the cent")
    result = policy(repo, "fix: round prices to the cent")
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("title", ["feat: add receipts", "fix: round prices"])
def test_draft_pr_skips_changelog_presence_with_notice(repo: Path, title: str):
    result = policy(repo, title, draft=True)
    assert result.returncode == 0, result.stderr
    assert "Draft" in result.stdout


@pytest.mark.parametrize(
    ("title", "passes"),
    [
        ("fix: internal retry", True),
        ("perf: faster sync", True),
        ("feat: add receipts", False),
        ("fix!: drop v1", False),
    ],
)
def test_skip_changelog_label_only_bypasses_non_breaking_fix_and_perf(
    repo: Path, title: str, passes: bool
):
    result = policy(repo, title, labels=("bug", "skip-changelog"))
    assert (result.returncode == 0) == passes, result.stderr
    assert ("only applies to non-breaking fix and perf" in result.stderr) == (not passes)


def test_non_releasing_pr_needs_no_changelog_entry(repo: Path):
    result = policy(repo, "ci: cache dependencies")
    assert result.returncode == 0, result.stderr


def test_github_actions_failures_are_multiline_error_annotations(repo: Path):
    result = policy(repo, "fix: round prices", env={"GITHUB_ACTIONS": "true"})
    assert result.returncode == 1
    error = next(line for line in result.stdout.splitlines() if line.startswith("::error::"))
    assert "%0A" in error and "skip-changelog" in error

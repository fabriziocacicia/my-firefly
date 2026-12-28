"""Check a pull request against the versioning and CHANGELOG.md policy.

Compares the working tree with --base. Without --event, only the manifest
version freeze and the CHANGELOG.md structure are checked. With a GitHub
pull_request event payload, the PR title and the CHANGELOG.md entry for
releasing PRs are checked too.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from check_version_sync import package_json_version, pyproject_version, uv_lock_version
from release_changelog import NEXT_SECTION_RE, UNRELEASED_HEADER_RE, extract_unreleased_notes

ROOT = Path(__file__).resolve().parents[1]
CHANGELOG = "CHANGELOG.md"
MANIFESTS = {
    "backend/pyproject.toml": pyproject_version,
    "backend/uv.lock": uv_lock_version,
    "frontend/package.json": package_json_version,
}
RELEASE_TYPES = ("feat", "fix", "perf")
TYPES = (*RELEASE_TYPES, "refactor", "test", "build", "ci", "chore", "docs", "style")
# Mirrors python-semantic-release's case-sensitive conventional commit parser.
TITLE_RE = re.compile(rf"^(?P<type>{'|'.join(TYPES)})(?:\([^()\n]+\))?(?P<breaking>!)?:\s+\S")
CATEGORIES = ("### Added", "### Changed", "### Fixed", "### Removed")
CATEGORY_LIST = "### Added, ### Changed, ### Fixed or ### Removed"
HEADING_RE = re.compile(r"^#{1,6}\s")
SKIP_LABEL = "skip-changelog"


def git_show(base: str, path: str) -> str | None:
    result = subprocess.run(["git", "show", f"{base}:{path}"], cwd=ROOT, capture_output=True)
    return result.stdout.decode("utf-8") if result.returncode == 0 else None


def read_worktree(path: str) -> str | None:
    try:
        return (ROOT / path).read_text(encoding="utf-8")
    except FileNotFoundError:
        return None


def check_manifest_versions(base: str) -> list[str]:
    errors = []
    for path, parse in MANIFESTS.items():
        before, after = git_show(base, path), read_worktree(path)
        if before is None or after is None or before == after:
            continue
        try:
            old, new = parse(before), parse(after)
        except ValueError as exc:
            errors.append(f"{path}: cannot read the version: {exc}")
            continue
        if old != new:
            errors.append(
                f"{path}: version changed from {old or '<missing>'} to {new or '<missing>'}. "
                "Revert it: only the Release workflow bumps versions."
            )
    return errors


def split_sections(text: str) -> tuple[str, list[str]]:
    """Return the '## [Unreleased]' section and the other '## [...]' sections."""
    starts = [match.start() for match in NEXT_SECTION_RE.finditer(text)]
    sections = [text[start:end].rstrip() for start, end in zip(starts, [*starts[1:], len(text)])]
    unreleased = next((s for s in sections if UNRELEASED_HEADER_RE.match(s)), "")
    return unreleased, [s for s in sections if not UNRELEASED_HEADER_RE.match(s)]


def check_changelog(before: str, after: str) -> list[str]:
    errors = []
    try:
        extract_unreleased_notes(after)
    except ValueError as exc:
        errors.append(str(exc))

    unreleased, released = split_sections(after)
    lines = unreleased.splitlines()[1:]
    headings = [i for i, line in enumerate(lines) if HEADING_RE.match(line)]
    if any(line.strip() for line in lines[: headings[0] if headings else len(lines)]):
        errors.append(
            f"CHANGELOG.md: put each '## [Unreleased]' entry under a {CATEGORY_LIST} heading."
        )
    for heading in (lines[i].rstrip() for i in headings):
        if heading not in CATEGORIES:
            errors.append(
                f"CHANGELOG.md: heading '{heading}' is not allowed under '## [Unreleased]'; "
                f"use {CATEGORY_LIST}."
            )

    _, released_before = split_sections(before)
    if released != released_before:
        changed = [s for s in released if s not in released_before]
        changed += [s for s in released_before if s not in released]
        headers = ", ".join(dict.fromkeys(s.partition("\n")[0] for s in changed)) or "their order"
        errors.append(
            f"CHANGELOG.md: released sections must not be added or edited (changed: {headers}). "
            "Add notes under '## [Unreleased]'; the Release workflow dates them."
        )
    return errors


def check_pull_request(pull_request: dict, unreleased_changed: bool) -> tuple[list[str], list[str]]:
    """Return errors and notices for the PR title and the CHANGELOG.md entry it requires."""
    title = pull_request["title"]
    match = TITLE_RE.match(title)
    if match is None:
        return [
            f"PR title {title!r} is not a Conventional Commit subject. Use 'type(scope)!: summary' "
            f"with type {', '.join(TYPES)}; '(scope)' and '!' are optional. The title becomes the "
            "squash commit subject that decides the next version."
        ], []

    kind, breaking = match["type"], bool(match["breaking"])
    if unreleased_changed or not (breaking or kind in RELEASE_TYPES):
        return [], []
    if pull_request.get("draft"):
        return [], [
            "Draft PR: skipping the CHANGELOG.md entry check until the PR is ready for review."
        ]
    skippable = kind in ("fix", "perf") and not breaking
    labels = {label["name"] for label in pull_request.get("labels", [])}
    if skippable and SKIP_LABEL in labels:
        return [], [f"'{SKIP_LABEL}' label: no CHANGELOG.md entry required."]

    release = "A breaking" if breaking else f"A '{kind}'"
    summary = f"{release} PR triggers a release, but '## [Unreleased]' in CHANGELOG.md is unchanged."
    entry = f"add a one-sentence, user-facing bullet under {CATEGORY_LIST} in '## [Unreleased]'"
    if not skippable:
        ignored = f" The '{SKIP_LABEL}' label only applies to non-breaking fix and perf PRs."
        return [f"{summary} Please {entry}.{ignored if SKIP_LABEL in labels else ''}"], []
    return [
        f"{summary} Either:\n  1. {entry}, or\n  2. apply the '{SKIP_LABEL}' label if the change "
        "is strictly internal (no user-visible effect)."
    ], []


def report(level: str, message: str) -> None:
    if os.environ.get("GITHUB_ACTIONS") == "true":
        escaped = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
        print(f"::{level}::{escaped}")
    else:
        print(f"{level.upper()}: {message}", file=sys.stderr if level == "error" else sys.stdout)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    parser.add_argument("--base", required=True, help="Git revision the PR is compared with.")
    parser.add_argument(
        "--event", type=Path, help="GitHub pull_request event payload (e.g. $GITHUB_EVENT_PATH)."
    )
    args = parser.parse_args(argv)

    errors: list[str] = []
    notices: list[str] = []
    try:
        subprocess.run(
            ["git", "rev-parse", "--verify", "--quiet", f"{args.base}^{{commit}}"],
            cwd=ROOT,
            check=True,
            capture_output=True,
        )
        errors += check_manifest_versions(args.base)
        before, after = git_show(args.base, CHANGELOG) or "", read_worktree(CHANGELOG) or ""
        if before != after:
            errors += check_changelog(before, after)
        if args.event is not None:
            event = json.loads(args.event.read_text(encoding="utf-8"))
            unreleased_changed = split_sections(before)[0] != split_sections(after)[0]
            pr_errors, notices = check_pull_request(event["pull_request"], unreleased_changed)
            errors += pr_errors
    except subprocess.CalledProcessError:
        errors.append(f"Unknown base revision {args.base!r}.")
    except (OSError, ValueError, KeyError) as exc:
        errors.append(f"Cannot check the PR policy: {exc!r}")

    for notice in notices:
        report("notice", notice)
    for error in errors:
        report("error", error)
    if errors:
        return 1
    print("OK: PR policy checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

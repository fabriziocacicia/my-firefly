from __future__ import annotations

import argparse
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

UNRELEASED_HEADER_RE = re.compile(r"(?m)^## \[Unreleased\]\s*$")
NEXT_SECTION_RE = re.compile(r"(?m)^## \[")


def _locate_unreleased_span(changelog_text: str) -> tuple[int, int, int]:
    header_match = UNRELEASED_HEADER_RE.search(changelog_text)
    if header_match is None:
        raise ValueError("CHANGELOG.md does not contain a '## [Unreleased]' section.")

    body_start = header_match.end()
    next_match = NEXT_SECTION_RE.search(changelog_text, pos=body_start)
    body_end = next_match.start() if next_match is not None else len(changelog_text)
    return header_match.start(), body_start, body_end


def extract_unreleased_notes(changelog_text: str) -> str:
    """Return the trimmed Markdown body under '## [Unreleased]' or raise ValueError if missing/empty."""
    _, body_start, body_end = _locate_unreleased_span(changelog_text)
    notes = changelog_text[body_start:body_end].strip()
    if not notes:
        raise ValueError("CHANGELOG.md '## [Unreleased]' section is empty.")
    return notes


def promote_unreleased(
    changelog_text: str,
    version: str,
    release_date: str | None = None,
) -> str:
    """Move '## [Unreleased]' notes into a dated '## [vX.Y.Z]' release section."""
    clean_version = version.strip().lstrip("v")
    if not clean_version:
        raise ValueError("Release version must be a non-empty string.")

    notes = extract_unreleased_notes(changelog_text)
    date_str = release_date or datetime.now(timezone.utc).date().isoformat()
    header_start, _, body_end = _locate_unreleased_span(changelog_text)

    prefix = changelog_text[:header_start]
    suffix = changelog_text[body_end:].lstrip("\n")

    promoted_block = (
        "## [Unreleased]\n\n"
        f"## [v{clean_version}] - {date_str}\n\n"
        f"{notes}\n"
    )
    if suffix:
        return f"{prefix}{promoted_block}\n{suffix}"
    return f"{prefix}{promoted_block}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract or promote curated notes from CHANGELOG.md."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    extract_parser = subparsers.add_parser(
        "extract", help="Print or write the current '## [Unreleased]' notes."
    )
    extract_parser.add_argument(
        "--changelog",
        type=Path,
        default=Path("CHANGELOG.md"),
        help="Path to CHANGELOG.md (default: CHANGELOG.md)",
    )
    extract_parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Optional output file path to write extracted notes.",
    )

    promote_parser = subparsers.add_parser(
        "promote", help="Promote '## [Unreleased]' into a dated release section."
    )
    promote_parser.add_argument("version", help="Release version (e.g. 0.1.0 or v0.1.0)")
    promote_parser.add_argument(
        "--date",
        default=None,
        help="Release date in YYYY-MM-DD (default: today UTC)",
    )
    promote_parser.add_argument(
        "--changelog",
        type=Path,
        default=Path("CHANGELOG.md"),
        help="Path to CHANGELOG.md (default: CHANGELOG.md)",
    )

    args = parser.parse_args(argv)

    try:
        content = args.changelog.read_text(encoding="utf-8")
        if args.command == "extract":
            notes = extract_unreleased_notes(content)
            if args.output is not None:
                args.output.write_text(f"{notes}\n", encoding="utf-8")
            else:
                print(notes)
            return 0

        if args.command == "promote":
            updated = promote_unreleased(content, args.version, release_date=args.date)
            args.changelog.write_text(updated, encoding="utf-8")
            print(f"Promoted '## [Unreleased]' to v{args.version.strip().lstrip('v')} in {args.changelog}.")
            return 0
    except (OSError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

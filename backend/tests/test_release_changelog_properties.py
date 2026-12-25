from datetime import date
import importlib.util
from pathlib import Path

from hypothesis import given, strategies as st
import pytest

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "release_changelog.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("release_changelog", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise FileNotFoundError(f"Cannot load {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_MOD = _load_module()

_SAFE_LINE = st.text(
    alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -.,:()/`",
    min_size=1,
    max_size=40,
).filter(lambda s: not s.startswith("## ["))


@given(
    prefix_lines=st.lists(_SAFE_LINE, max_size=3),
    unreleased_lines=st.lists(_SAFE_LINE, min_size=1, max_size=5),
    prior_releases=st.lists(
        st.tuples(
            st.integers(min_value=0, max_value=5),
            st.integers(min_value=0, max_value=10),
            st.integers(min_value=0, max_value=20),
            st.dates(min_value=date(2024, 1, 1), max_value=date(2026, 12, 31)),
            _SAFE_LINE,
        ),
        max_size=3,
    ),
    major=st.integers(min_value=0, max_value=10),
    minor=st.integers(min_value=0, max_value=20),
    patch=st.integers(min_value=0, max_value=50),
    leading_v=st.booleans(),
    release_date=st.dates(min_value=date(2026, 1, 1), max_value=date(2030, 12, 31)),
)
def test_promote_unreleased_preserves_prefix_and_prior_releases(
    prefix_lines: list[str],
    unreleased_lines: list[str],
    prior_releases: list[tuple[int, int, int, date, str]],
    major: int,
    minor: int,
    patch: int,
    leading_v: bool,
    release_date: date,
) -> None:
    prefix = "\n".join(prefix_lines) + "\n\n" if prefix_lines else ""
    notes = "\n".join(f"- {line.strip()}" for line in unreleased_lines).strip()
    prior_block = "".join(
        f"## [v{maj}.{mi}.{pa}] - {dt.isoformat()}\n\n- {body}\n\n"
        for maj, mi, pa, dt, body in prior_releases
    )
    changelog = f"{prefix}## [Unreleased]\n\n{notes}\n\n{prior_block}"

    assert _MOD.extract_unreleased_notes(changelog) == notes

    version_str = f"{'v' if leading_v else ''}{major}.{minor}.{patch}"
    clean_version = f"{major}.{minor}.{patch}"
    date_str = release_date.isoformat()

    promoted = _MOD.promote_unreleased(changelog, version_str, release_date=date_str)

    # Prefix preserved verbatim before ## [Unreleased]
    assert promoted.startswith(f"{prefix}## [Unreleased]\n\n")
    # New release header and exact notes present
    expected_release = f"## [v{clean_version}] - {date_str}\n\n{notes}\n"
    assert expected_release in promoted
    # Prior release sections preserved verbatim
    if prior_block:
        assert promoted.endswith(prior_block)
    # Fresh empty ## [Unreleased] raises ValueError when extracted again
    with pytest.raises(ValueError):
        _MOD.extract_unreleased_notes(promoted)


@given(
    ws=st.text(alphabet=" \t\r\n", max_size=10),
    bad_version=st.sampled_from(["", "   ", "v", "vvv"]),
)
def test_changelog_rejects_empty_unreleased_or_version(
    ws: str, bad_version: str
) -> None:
    empty = f"# Changelog\n\n## [Unreleased]{ws}"
    with pytest.raises(ValueError):
        _MOD.extract_unreleased_notes(empty)
    with pytest.raises(ValueError):
        _MOD.promote_unreleased(empty, "1.0.0", release_date="2026-12-25")

    valid = "# Changelog\n\n## [Unreleased]\n\n- Item\n"
    with pytest.raises(ValueError):
        _MOD.promote_unreleased(valid, bad_version, release_date="2026-12-25")

    missing_header = "# Changelog\n\n- No header\n"
    with pytest.raises(ValueError):
        _MOD.extract_unreleased_notes(missing_header)

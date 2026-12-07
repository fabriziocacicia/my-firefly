import importlib.util
import tempfile
import unittest
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "release_changelog.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("release_changelog", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise FileNotFoundError(f"Cannot load {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ReleaseChangelogTests(unittest.TestCase):
    def test_extract_unreleased_notes_without_prior_releases(self):
        mod = _load_module()
        changelog = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "### Added\n"
            "- Receipt workbench support.\n\n"
        )
        self.assertEqual(
            mod.extract_unreleased_notes(changelog),
            "### Added\n- Receipt workbench support.",
        )

    def test_extract_unreleased_notes_stops_before_existing_release(self):
        mod = _load_module()
        changelog = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "### Fixed\n"
            "- Fix price rounding.\n\n"
            "## [v0.1.0] - 2026-12-07\n\n"
            "### Added\n"
            "- Initial release.\n"
        )
        self.assertEqual(
            mod.extract_unreleased_notes(changelog),
            "### Fixed\n- Fix price rounding.",
        )

    def test_extract_unreleased_notes_raises_when_missing_or_empty(self):
        mod = _load_module()
        with self.assertRaises(ValueError):
            mod.extract_unreleased_notes("# Changelog\n\n## [v0.1.0] - 2026-12-07\n- Initial\n")

        with self.assertRaises(ValueError):
            mod.extract_unreleased_notes(
                "# Changelog\n\n## [Unreleased]\n\n   \n## [v0.1.0] - 2026-12-07\n- Initial\n"
            )

    def test_promote_unreleased_initial_release(self):
        mod = _load_module()
        changelog = (
            "# Changelog\n\n"
            "All notable changes to this project will be documented in this file.\n\n"
            "## [Unreleased]\n\n"
            "### Added\n"
            "- Initial feature set.\n"
        )
        promoted = mod.promote_unreleased(changelog, "0.1.0", release_date="2026-12-07")
        expected = (
            "# Changelog\n\n"
            "All notable changes to this project will be documented in this file.\n\n"
            "## [Unreleased]\n\n"
            "## [v0.1.0] - 2026-12-07\n\n"
            "### Added\n"
            "- Initial feature set.\n"
        )
        self.assertEqual(promoted, expected)

    def test_promote_unreleased_preserves_older_releases(self):
        mod = _load_module()
        changelog = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "### Added\n"
            "- New analytics view.\n\n"
            "## [v0.1.0] - 2026-12-07\n\n"
            "### Added\n"
            "- Initial feature set.\n"
        )
        promoted = mod.promote_unreleased(changelog, "0.2.0", release_date="2026-12-08")
        expected = (
            "# Changelog\n\n"
            "## [Unreleased]\n\n"
            "## [v0.2.0] - 2026-12-08\n\n"
            "### Added\n"
            "- New analytics view.\n\n"
            "## [v0.1.0] - 2026-12-07\n\n"
            "### Added\n"
            "- Initial feature set.\n"
        )
        self.assertEqual(promoted, expected)

    def test_promote_unreleased_normalizes_v_prefix_and_rejects_blank_version(self):
        mod = _load_module()
        changelog = "# Changelog\n\n## [Unreleased]\n\n- Something.\n"
        promoted = mod.promote_unreleased(changelog, "v0.2.0", release_date="2026-12-08")
        self.assertIn("## [v0.2.0] - 2026-12-08", promoted)
        self.assertNotIn("vv0.2.0", promoted)

        with self.assertRaises(ValueError):
            mod.promote_unreleased(changelog, "   ", release_date="2026-12-08")

    def test_cli_extract_and_promote(self):
        mod = _load_module()
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)
            changelog_file = tmp_path / "CHANGELOG.md"
            output_file = tmp_path / "notes.md"

            changelog_file.write_text(
                "# Changelog\n\n## [Unreleased]\n\n### Added\n- Item A.\n",
                encoding="utf-8",
            )

            rc = mod.main(
                ["extract", "--changelog", str(changelog_file), "--output", str(output_file)]
            )
            self.assertEqual(rc, 0)
            self.assertEqual(output_file.read_text(encoding="utf-8"), "### Added\n- Item A.\n")

            rc_promote = mod.main(
                ["promote", "0.1.0", "--date", "2026-12-07", "--changelog", str(changelog_file)]
            )
            self.assertEqual(rc_promote, 0)
            updated = changelog_file.read_text(encoding="utf-8")
            self.assertIn("## [Unreleased]\n\n## [v0.1.0] - 2026-12-07\n\n### Added\n- Item A.\n", updated)

            rc_empty = mod.main(["extract", "--changelog", str(changelog_file)])
            self.assertEqual(rc_empty, 1)

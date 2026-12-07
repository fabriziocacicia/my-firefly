import tempfile
import tomllib
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.version import APP_VERSION, load_app_version
from app.main import app


def _read_expected_pyproject_version() -> str:
    pyproject_path = Path(__file__).resolve().parents[1] / "pyproject.toml"
    with pyproject_path.open("rb") as f:
        data = tomllib.load(f)
    return data["project"]["version"]


class VersionTests(unittest.TestCase):
    def test_load_app_version_reads_pyproject(self):
        expected = _read_expected_pyproject_version()
        self.assertEqual(load_app_version(), expected)
        self.assertEqual(APP_VERSION, expected)

    def test_load_app_version_handles_valid_and_invalid_files(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_path = Path(tmpdir)

            valid_file = tmp_path / "valid.toml"
            valid_file.write_text('[project]\nversion = " 1.2.3 "\n', encoding="utf-8")
            self.assertEqual(load_app_version(valid_file), "1.2.3")

            missing_file = tmp_path / "missing.toml"
            self.assertEqual(load_app_version(missing_file), "0.0.0-unknown")

            invalid_toml = tmp_path / "invalid.toml"
            invalid_toml.write_text("[project\nversion = 1.2.3\n", encoding="utf-8")
            self.assertEqual(load_app_version(invalid_toml), "0.0.0-unknown")

            missing_version = tmp_path / "no_version.toml"
            missing_version.write_text('[project]\nname = "demo"\n', encoding="utf-8")
            self.assertEqual(load_app_version(missing_version), "0.0.0-unknown")

            blank_version = tmp_path / "blank_version.toml"
            blank_version.write_text('[project]\nversion = "   "\n', encoding="utf-8")
            self.assertEqual(load_app_version(blank_version), "0.0.0-unknown")

    def test_health_endpoint_exposes_app_version(self):
        expected = _read_expected_pyproject_version()
        client = TestClient(app)
        response = client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "status": "ok",
                "app": "Firefly III Companion",
                "version": expected,
            },
        )

    def test_fastapi_and_openapi_expose_app_version(self):
        expected = _read_expected_pyproject_version()
        self.assertEqual(app.version, expected)
        client = TestClient(app)
        response = client.get("/api/v1/openapi.json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["info"]["version"], expected)

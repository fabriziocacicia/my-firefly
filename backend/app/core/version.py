import tomllib
from pathlib import Path

DEFAULT_PYPROJECT_PATH = Path(__file__).resolve().parents[2] / "pyproject.toml"


def load_app_version(pyproject_path: Path = DEFAULT_PYPROJECT_PATH) -> str:
    """Load the application version from pyproject.toml, returning a safe fallback if unavailable."""
    try:
        with pyproject_path.open("rb") as f:
            data = tomllib.load(f)
    except (OSError, tomllib.TOMLDecodeError):
        return "0.0.0-unknown"

    version = data.get("project", {}).get("version")
    if isinstance(version, str) and version.strip():
        return version.strip()
    return "0.0.0-unknown"


APP_VERSION: str = load_app_version()

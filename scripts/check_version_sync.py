import json
import re
import sys
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11 (e.g. macOS system python3)
    tomllib = None


def _parse_pyproject_fallback(text: str) -> str:
    in_project = False
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("["):
            in_project = line == "[project]"
            continue
        if in_project:
            match = re.match(r'^version\s*=\s*["\']([^"\']+)["\']', line)
            if match:
                return match.group(1).strip()
    return ""


def _parse_uv_lock_fallback(text: str) -> str:
    blocks = re.split(r"(?m)^\[\[package\]\]\s*$", text)
    for block in blocks[1:]:
        name_match = re.search(r'(?m)^name\s*=\s*["\']([^"\']+)["\']', block)
        if name_match and name_match.group(1) == "firefly-companion-backend":
            ver_match = re.search(r'(?m)^version\s*=\s*["\']([^"\']+)["\']', block)
            return ver_match.group(1).strip() if ver_match else ""
    return ""


def read_pyproject_version(repo_root: Path) -> str:
    path = repo_root / "backend" / "pyproject.toml"
    if tomllib is not None:
        with path.open("rb") as f:
            data = tomllib.load(f)
        version = data.get("project", {}).get("version")
        return version.strip() if isinstance(version, str) else ""
    return _parse_pyproject_fallback(path.read_text(encoding="utf-8"))


def read_package_json_version(repo_root: Path) -> str:
    path = repo_root / "frontend" / "package.json"
    with path.open("r", encoding="utf-8") as f:
        data = json.load(f)
    version = data.get("version")
    return version.strip() if isinstance(version, str) else ""


def read_uv_lock_version(repo_root: Path) -> str:
    path = repo_root / "backend" / "uv.lock"
    if tomllib is not None:
        with path.open("rb") as f:
            data = tomllib.load(f)
        for package in data.get("package", []):
            if package.get("name") == "firefly-companion-backend":
                version = package.get("version")
                return version.strip() if isinstance(version, str) else ""
        return ""
    return _parse_uv_lock_fallback(path.read_text(encoding="utf-8"))


def main() -> int:
    repo_root = Path(__file__).resolve().parents[1]
    versions = {
        "backend/pyproject.toml": read_pyproject_version(repo_root),
        "frontend/package.json": read_package_json_version(repo_root),
        "backend/uv.lock": read_uv_lock_version(repo_root),
    }

    for source, version in versions.items():
        print(f"{source}: {version or '<missing>'}")

    unique_versions = set(versions.values())
    if "" in unique_versions or len(unique_versions) != 1:
        print("ERROR: Application versions are missing or out of sync.", file=sys.stderr)
        return 1

    print(f"OK: All application manifests agree on version {next(iter(unique_versions))}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

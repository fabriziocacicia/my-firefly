# ADR-002: Unified Application Versioning and On-Demand Semantic Releases

## Status
Accepted

## Date
2026-12-07

## Context
`my-firefly` is a monorepo containing a FastAPI backend (`backend/`) and a React/Vite frontend (`frontend/`), built and deployed together via `docker-compose.yml` on a self-hosted home server (updated manually with `git pull && docker compose up -d --build`).

Previously:
- Both `backend/pyproject.toml` and `frontend/package.json` were hardcoded at `0.1.0` with no synchronization mechanism.
- Neither the backend API (`FastAPI` OpenAPI metadata, `GET /health`) nor the frontend UI exposed the application version.
- The repository had no Git tags, changelog, or release workflow, despite already following Conventional Commits.

Issue #25 required evaluating:
1. Whether `backend` and `frontend` should be versioned separately.
2. Whether component versions should be decoupled from a public-facing user version.

## Decision
1. **Unified (Lockstep) Semantic Versioning:**
   - The entire application shares a single SemVer version, starting from `0.1.0`.
   - `backend/pyproject.toml` and `frontend/package.json` are kept in lockstep and validated for consistency in CI.
2. **Public-Facing Version Equals Component Version:**
   - There is no separate marketing or user-facing version scheme. The same `X.Y.Z` version is exposed consistently across:
     - **Backend:** `FastAPI(version=...)` (OpenAPI schema) and `GET /health` (`version` field).
     - **Frontend:** injected at build time from `frontend/package.json` via Vite `define` and displayed discretely in the application footer.
     - **Releases:** Git tags (`vX.Y.Z`), `CHANGELOG.md`, and GitHub Releases.
3. **Preserve Independent Docker Build Contexts:**
   - `docker-compose.yml` builds `./backend` and `./frontend` with separate contexts to preserve Docker layer caching. Each service reads the version from its own manifest (`backend/pyproject.toml` and `frontend/package.json`) rather than copying a root-level file outside its build context.
4. **On-Demand Automated Releases via `python-semantic-release`:**
   - Releases are triggered manually via GitHub Actions (`workflow_dispatch`) rather than keeping a permanently open release PR or releasing on every push to `main`.
   - `release.yml` mints a short-lived installation token via a dedicated GitHub App (`RELEASE_APP_CLIENT_ID` variable / `RELEASE_APP_PRIVATE_KEY` secret) added to the `main` Ruleset bypass list (`Always`), so protected-branch rules remain enforced for human pushes while allowing on-demand automated releases.
   - `python-semantic-release` inspects Conventional Commit PR titles since the last tag (`parse_squash_commits = false`, ignoring extended squash bodies) to compute the next SemVer version (`fix:` → patch, `feat:` → minor, breaking changes → major/minor), updates `backend/pyproject.toml`, `backend/uv.lock`, and `frontend/package.json`, and creates the release commit and `vX.Y.Z` tag.
   - Release notes are curated by contributors/agents under `## [Unreleased]` in `CHANGELOG.md` (governed by `AGENTS.md`) rather than auto-generated from raw commit messages. `release.yml` extracts `## [Unreleased]` for an explicit **Release Preview** (including in `dry_run: true` runs), promotes it to `## [vX.Y.Z] - YYYY-MM-DD` via `scripts/release_changelog.py` inside `build_command`, and publishes the GitHub Release via `gh release create --notes-file`.
   - Deployment to the home server remains manual (`git pull && docker compose up -d --build`).

## Alternatives Considered

### Alternative 1: Independent Backend and Frontend Versioning
- **Pros:** Each component version reflects only changes in its own directory.
- **Cons:** Introduces a frontend/backend compatibility matrix, dual tags, and dual changelogs despite both services being tightly coupled and always deployed together.
- **Rejected:** Adds operational complexity with no benefit while there are no external API consumers or independent deployment pipelines.

### Alternative 2: Separate Public-Facing and Component Versions
- **Pros:** Allows marketing/product milestones to diverge from technical versions.
- **Cons:** Creates ambiguity ("which version am I running?") and extra mapping overhead for a single-application self-hosted tool.
- **Rejected:** A unified version is immediately clear across UI, API, and Git history.

### Alternative 3: PR-Based Release Automation (`release-please`)
- **Pros:** Reviews release changes in a dedicated PR before tagging.
- **Cons:** Keeps a permanently open release PR on GitHub, which adds repository noise for a single-maintainer home-server workflow.
- **Rejected:** On-demand `workflow_dispatch` gives the same control over release timing without an always-open PR.

### Alternative 4: Automatic Release on Every Push to `main`
- **Pros:** Zero-click releases.
- **Cons:** Creates a release and changelog entry for every individual merged PR, even when batching multiple small changes before rebuilding the home server.
- **Rejected:** On-demand triggering lets the operator decide when a set of changes constitutes a release.

## Consequences
- Every runtime surface (UI footer, `/health`, OpenAPI docs) and repository artifact (manifests, tags, `CHANGELOG.md`, GitHub Releases) reports the same version.
- Docker build contexts remain isolated (`./backend` and `./frontend`), preserving layer caching.
- CI fails fast if `backend/pyproject.toml` and `frontend/package.json` drift out of sync.
- Cutting a release takes one click in GitHub Actions, with automatic SemVer calculation from PR titles, an explicit preview of curated release notes, and automated promotion of `CHANGELOG.md`, followed by the existing manual pull/rebuild on the home server.
- If independent API consumers or separate deployment lifecycles emerge in the future, this ADR can be superseded to introduce per-component versioning.

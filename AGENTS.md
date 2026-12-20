# Repository Agent Guidelines (`my-firefly`)

## Repository Overview
- `backend/`: Python 3.13 + FastAPI + SQLModel + Alembic, managed with `uv`.
- `frontend/`: React + TypeScript + Vite + Tailwind CSS, managed with `bun`.
- `docker-compose.prod.yml`: Runs `prod` using immutable `linux/arm64` GHCR release images (`APP_ENV=prod`, ports `5173`/`8000`).
- `docker-compose.yml`: Builds and runs the isolated `dev` environment (`APP_ENV=dev`, ports `5174`/`8001`, clean local builds).
- `scripts/`: Local verification, maintenance and release helpers (`verify.py`, `check_version_sync.py`, `release_changelog.py`, `refresh_dev_from_prod.py`).
- `docs/designs/` & `docs/decisions/`: Design specifications and Architecture Decision Records (ADRs).

## Versioning & PR Titles
- The application uses **unified (lockstep) SemVer** across `backend/pyproject.toml`, `backend/uv.lock`, and `frontend/package.json` (see `docs/decisions/ADR-002-unified-versioning.md`).
- **Do not manually edit version numbers** in manifests during normal feature/fix PRs; versions are bumped only by the on-demand Release workflow.
- [`releaserc.toml`](releaserc.toml) sets `parse_squash_commits = false`, meaning **PR titles** (which become squash-commit subjects on `main`) determine SemVer bumps (`fix:` → patch, `feat:` → minor, `!:` / `BREAKING CHANGE` → breaking). Write accurate Conventional Commit PR titles.

## Curated `CHANGELOG.md`
- Every PR that introduces user-facing changes (`feat`, `fix`, `perf`, or breaking changes) **must** update `CHANGELOG.md` under `## [Unreleased]` using [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) headings:
  - `### Added`
  - `### Changed`
  - `### Fixed`
  - `### Removed`
- Write one short, user-facing sentence per bullet: the headline change and why it matters to the user. Leave the detailed list of behaviors to the PR description. **Do not** paste raw commit logs or internal implementation details (e.g. Alembic revision IDs, internal helper names, test refactors).
- Purely internal PRs (`chore`, `ci`, `test`, `docs`, internal `refactor`) do not require a `CHANGELOG.md` entry.
- **Do not** manually create or edit dated `## [vX.Y.Z]` sections; the Release workflow automatically promotes `## [Unreleased]` via `scripts/release_changelog.py`.

## Local Verification Commands
Run `python3 scripts/verify.py` from the repository root before committing or opening a PR. It checks version sync, validates `CHANGELOG.md` when changed, and runs both suites without Docker.
Use `--changed`, `--backend` or `--frontend` only during iteration; a partial run does not replace the full check. Add `--keep-going` to see all failures. See [local CI checks](README.md#running-the-ci-checks-locally).

## Documentation Hygiene
- Keep `README.md`, `AGENTS.md`, and `docs/` in sync whenever workflows, scripts, CLI flags, or public interfaces change.

## Frontend UI Invariants
- **Modal backdrop dismiss:** Never close a modal using a bare `onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}` handler (which accidentally closes the dialog when a user drags/selects text from inside the modal onto the backdrop). Always use [`useModalBackdropClose`](frontend/src/hooks/useModalBackdropClose.ts) so a modal only dismisses when both pointer-down and pointer-up happen on the backdrop itself.
- **Dropdown controls in modals:** Prefer [`PortalSelect`](frontend/src/components/common/PortalSelect.tsx) or domain comboboxes over raw native `<select>` elements inside modals.
- **Modal keyboard UX:** Never hand-roll `keydown` Escape listeners for a modal. Always use [`useModalKeyboard`](frontend/src/hooks/useModalKeyboard.ts) to get Escape-to-close, the Tab focus trap, initial focus and focus restore on close. Put `ref={dialogRef}` on the inner panel, pass the same `disabled` busy flag to both modal hooks while saving, and use `initialFocusRef` instead of `autoFocus`. Inner controls that handle Escape themselves (open dropdowns) must call `preventDefault()` so the modal stays open.

## Runtime & Live Verification
- **Remote Docker:** `dev` and `prod` Docker stacks run on a separate host; Never run `docker`/`docker compose` commands here.
- **Local scope:** You can run offline checks locally; ad-hoc local dev servers (`uvicorn`, `bun --bun run dev`) are fine when useful.
- **Live handoff:** For container rebuilds, logs, or live E2E/UI verification, give the user the exact host commands and ask them to report back.

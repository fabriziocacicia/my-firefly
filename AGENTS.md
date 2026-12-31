# Repository Agent Guidelines (`my-firefly`)

## Repository Overview
- `backend/`: Python 3.13 + FastAPI + SQLModel + Alembic, managed with `uv`.
- `frontend/`: React + TypeScript + Vite + Tailwind CSS, managed with `bun`.
- `docker-compose.prod.yml`: Runs `prod` using immutable `linux/arm64` GHCR release images (`APP_ENV=prod`, ports `5173`/`8000`).
- `docker-compose.yml`: Builds and runs the isolated `dev` environment (`APP_ENV=dev`, ports `5174`/`8001`, clean local builds).
- `scripts/`: Local verification, maintenance, CI reporting and release helpers (`verify.py`, `check_pr_policy.py`, `check_version_sync.py`, `release_changelog.py`, `report_ci_failure.py`, `refresh_dev_from_prod.py`).
- `docs/designs/` & `docs/decisions/`: Design specifications and Architecture Decision Records (ADRs).

## Versioning & PR Titles
- Backend and frontend share one SemVer version that only the on-demand Release workflow bumps (see `docs/decisions/ADR-002-unified-versioning.md`).
- Keep `vX.Y.Z` for Git tags and GitHub Releases; publish both GHCR images as `:X.Y.Z` and `:latest`.
- PR titles become the squash-commit subjects on `main` that decide the bump (`fix:`/`perf:` → patch, `feat:` → minor, `!` → breaking). Pick the type by the user-visible effect: `feat` for new capabilities, `fix` for corrected behavior, and `refactor`, `test`, `ci`, `docs` or `chore` when users see no difference.

## Curated `CHANGELOG.md`
- PRs with user-facing changes add an entry under `## [Unreleased]`; purely internal PRs do not.
- Write one short, user-facing sentence per bullet: the headline change and why it matters to the user. Leave the detailed list of behaviors to the PR description. **Do not** paste raw commit logs or internal implementation details (e.g. Alembic revision IDs, internal helper names, test refactors).
- The [`pr-policy`](.github/workflows/pr-policy.yml) check enforces the title format, frozen manifest versions and the `CHANGELOG.md` structure; its failure message explains the fix.

## Local Verification Commands
Run `python3 scripts/verify.py` from the repository root before committing or opening a PR. It checks version sync and the local part of the PR policy (`CHANGELOG.md` structure, frozen manifest versions), then runs both suites without Docker.
Use `--changed`, `--backend` or `--frontend` only during iteration; a partial run does not replace the full check. Add `--keep-going` to see all failures. See [local CI checks](README.md#running-the-ci-checks-locally).

## Documentation Hygiene
- Keep `README.md`, `AGENTS.md`, and `docs/` in sync whenever workflows, scripts, CLI flags, or public interfaces change.

## Frontend UI Invariants
- **Price history:** Use `receipt_line_total` for the linked receipt calculator and `paid_price` for ordinary splits. A receipt's `paid_price` is already a unit rate.
- **Al Volo:** Keep both voucher modes read-only. Use `is_preferred_voucher` from the asset account response for the initial choice, not additional Firefly calls. See the [M4 surface contract](docs/designs/mobile_and_desktop_ux_rethink.md#47-ux-surface-contracts).
- **Accessible overlay primitives (`@base-ui/react`):** Use `@base-ui/react` (`Dialog`, `Drawer` with `<Drawer.VirtualKeyboardProvider>`, `Popover`, `Select`, `Combobox`) for all new overlays and surface-complete modal migrations. Gate busy overlays with `disablePointerDismissal={busy}` and cancel `'escape-key'` / `'outside-press'` in `onOpenChange` while busy. Inner controls that handle `Escape` themselves must call `preventDefault()` and `stopPropagation()` so parent overlays stay open. Never mix legacy raw `document.body` portals inside Base UI `Dialog` or `Drawer` surfaces.
- **Legacy modals (until migrated surface-by-surface):** Existing modals use [`useModalBackdropClose`](frontend/src/hooks/useModalBackdropClose.ts), [`useModalKeyboard`](frontend/src/hooks/useModalKeyboard.ts) and [`PortalSelect`](frontend/src/components/common/PortalSelect.tsx) (now backed by `@base-ui/react/popover`); [`modalInvariants.test.ts`](frontend/src/hooks/modalInvariants.test.ts) and [`dropdownEscape.test.tsx`](frontend/src/hooks/dropdownEscape.test.tsx) enforce these rules via `bun test`.

## Runtime & Live Verification
- **Remote Docker:** `dev` and `prod` Docker stacks run on a separate host; Never run `docker`/`docker compose` commands here.
- **Local scope:** You can run offline checks locally; ad-hoc local dev servers (`uvicorn`, `bun --bun run dev`) are fine when useful.
- **Live handoff:** For container rebuilds, logs, or live E2E/UI verification, give the user the exact host commands and ask them to report back.

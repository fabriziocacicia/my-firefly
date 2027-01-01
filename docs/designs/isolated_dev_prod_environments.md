# Spec: Isolated `prod` (GHCR) & `dev` Environments with Firefly Read-Only Guard — V1

- **Issue:** [#94](https://github.com/fabriziocacicia/my-firefly/issues/94)
- **PR:** [#104](https://github.com/fabriziocacicia/my-firefly/pull/104) (`chore(env): isolate prod (GHCR) and dev environments with Firefly read-only guard`)
- **Prerequisite CI PR:** [#106](https://github.com/fabriziocacicia/my-firefly/pull/106) (merged — publishes `linux/arm64` GHCR images on release)
- **Idea One-Pager:** [`docs/ideas/issue-94-isolated-dev-prod-environments.md`](../ideas/issue-94-isolated-dev-prod-environments.md)
- **Status:** Implemented

---

## 1. Objective & Scope

### Problem
Today all PR and Alembic migration testing runs against the single Docker Compose stack and `./data/companion.db` of the production companion app, creating Alembic branch conflicts and risking corruption of production data and the single live Firefly III instance.

### User & Deployment Context
- **User:** Solo developer / single user coding on a development Mac without Docker, running both `prod` and `dev` Docker Compose stacks simultaneously on a separate Mac-server (`192.168.1.25`, Apple Silicon M1 with OrbStack), and accessing the UI from LAN devices (with future exposure planned via Traefik 3rd-level subdomains).
- **Classification (`chore(env):`):** Internal infrastructure, operational safety, and development tooling; does not require a `CHANGELOG.md` entry per [`AGENTS.md`](../../AGENTS.md). GHCR images for `prod` are published automatically on the next real `feat`/`fix` release.

### Goals (V1)
1. **Immutable `prod` stack (`docker-compose.prod.yml`):** Zero git repo, zero local `docker build`, and zero source bind-mounts on the Mac-server. Runs `linux/arm64` GHCR release images (`:latest` by default, pinnable via `IMAGE_TAG=X.Y.Z` for Git tag `vX.Y.Z`) using the existing `./data` directory and ports `5173`/`8000`.
2. **Automatic pre-migration backup in `prod`:** Whenever `APP_ENV=prod` starts up with pending Alembic migrations, automatically take a WAL-safe `sqlite3.backup()` snapshot into `<db_dir>/backups/` (retaining the newest 10) before running `alembic upgrade head`, requiring zero manual host scripts during `docker compose pull && docker compose up -d`.
3. **Isolated `dev` stack (`docker-compose.yml`):** Runs from a single local git clone via clean `docker compose up -d --build` (no source bind-mounts) on separate ports (`5174`/`8001`), separate project/container/network names, and its own isolated `./data` directory.
4. **Firefly III Read-Only Guard (`APP_ENV=dev`):** Connects to the single live Firefly III instance read-only by default; blocks all non-read HTTP calls (`POST`, `PUT`, `PATCH`, `DELETE`) at the `httpx2.AsyncClient` layer, logs lean dry-run method/URL/payload (without auth headers), returns HTTP `403` with a clear message, and fails async sync jobs cleanly.
5. **Visible `DEV` UI & On-Demand Write Toggle:** Integrated `DEV` treatment inside `Navbar` (3px top accent bar, `FlaskConical` brand icon with mobile corner `DEV` badge, `DEV` pill replacing `Companion`, amber active nav tabs except `Music Orders`, and a unified right-side Firefly connection + read-only/write-guard popover with live `MM:SS` countdown when writes are temporarily unlocked for 15 minutes), `[DEV]` browser tab title prefix, and instant in-memory toggle (always resets to read-only on restart).
6. **Hot WAL-Safe Snapshot Script (`scripts/refresh_dev_from_prod.py`):** Clones `prod`'s live SQLite DB and receipts into `dev` using `sqlite3.backup()` + APFS copy-on-write `cp -cR` (with standard-copy fallback and `--no-receipts`), guarded against overwriting `prod`.

---

## 2. Tech Stack

- **Backend:** Python 3.13, FastAPI, SQLModel, Alembic, `httpx2`, `pydantic-settings`, SQLite (WAL mode), `uv` (`uv 0.13.6`).
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, `lucide-react`, `bun` (`bun 1.4.5`), Nginx reverse proxy (`/api/` → `http://backend:8000/api/`).
- **Containers & Tooling:** Docker Compose (OrbStack on Apple Silicon M1), GHCR `linux/arm64` images, Python 3 stdlib host script (`scripts/refresh_dev_from_prod.py`).

---

## 3. Architecture & Technical Contracts

### 3.1 Docker Compose Topology (`prod` vs `dev`)

Both stacks rely on [`frontend/nginx.conf`](../../frontend/nginx.conf) proxying relative `/api/` requests to each stack's internal `backend:8000` service, and [`frontend/src/api/client.ts`](../../frontend/src/api/client.ts) using relative `BASE_URL = '/api/v1'`. This keeps LAN `IP:port` access and future Traefik 3rd-level subdomains identical without hardcoded hostnames.

| Dimension | `prod` (`docker-compose.prod.yml`) | `dev` (`docker-compose.yml`) |
|---|---|---|
| Compose project `name` | `my-firefly-prod` | `my-firefly-dev` |
| Image / Build | `ghcr.io/fabriziocacicia/my-firefly-{backend,frontend}:${IMAGE_TAG:-latest}` (no `build:`) | Local clean `build:` (`docker compose up -d --build`, no source bind-mounts) |
| Containers | `firefly_companion_prod_backend`, `firefly_companion_prod_frontend` | `firefly_companion_dev_backend`, `firefly_companion_dev_frontend` |
| Ports | `${FRONTEND_PORT:-5173}:5173`, `${BACKEND_PORT:-8000}:8000` | `${FRONTEND_PORT:-5174}:5173`, `${BACKEND_PORT:-8001}:8000` |
| Data mount | `${DATA_DIR:-./data}:/app/data` | `${DATA_DIR:-./data}:/app/data` (inside `dev` git clone) |
| `APP_ENV` | `prod` | `${APP_ENV:-dev}` |
| `DEV_FIREFLY_WRITE_TTL_MINUTES` | — | `${DEV_FIREFLY_WRITE_TTL_MINUTES:-15}` |
| `CORS_ORIGINS` default | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://localhost:8000` | Includes `5174`, `8001`, `5173`, `8000`, `3000` |

**Mac-server `prod` upgrade workflow:**
```bash
docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d
```
- **One-time migration from legacy stack:** On the Mac-server, run `docker compose down` on the legacy repo stack once before bringing up `docker-compose.prod.yml` so ports `5173`/`8000` are released cleanly while preserving `./data` intact.

**Mac-server `dev` test workflow:**
```bash
git checkout <pr-branch>
python3 scripts/refresh_dev_from_prod.py
docker compose up -d --build
```

---

### 3.2 Backend Configuration (`backend/app/core/config.py`)

Add to `Settings`:
- `APP_ENV: Literal["prod", "dev"] = "prod"`
  - `@field_validator("APP_ENV", mode="before")`: strips whitespace and lowercases strings (so `" DEV "` → `"dev"`).
  - Defaults to `"prod"` for full backwards compatibility with existing `.env` files on `prod` and all existing `pytest` suites.
- `DEV_FIREFLY_WRITE_TTL_MINUTES: int = 15`
  - Validated `1 <= value <= 120` (clear `ValueError` otherwise).
- `GET /health` in `backend/app/main.py` stays **unchanged** (`{"status": "ok", "app": settings.PROJECT_NAME, "version": APP_VERSION}`) to preserve backwards compatibility and `backend/tests/test_version.py`.

---

### 3.3 Firefly III Read-Only Guard (`backend/app/core/environment.py` + `backend/app/services/firefly.py`)

#### In-Memory Write Guard (`FireflyWriteGuard`)
Single-worker in-memory state manager (no database persistence so restarts always re-lock `dev`):
- Protected by a `threading.Lock` so concurrent async handlers and background threads see consistent state.
- Uses `time.monotonic()` for expiration comparisons (immune to wall-clock adjustments) and `datetime.now(timezone.utc)` for the `writes_expires_at` ISO timestamp returned to the UI.
- Behavior by environment:
  - **`APP_ENV == "prod"`:** `is_write_allowed()` always returns `True`; `writes_expires_at` is always `None`; attempting to toggle raises HTTP `403`.
  - **`APP_ENV == "dev"`:**
    - Starts with `writes_enabled = False` on process boot.
    - `set_writes_enabled(True)` sets monotonic deadline `now_mono + ttl_minutes * 60` and UTC `expires_at`.
    - `set_writes_enabled(False)` immediately clears the deadline (`writes_enabled = False`, `writes_expires_at = None`).
    - When `now_mono >= deadline`, status transparently evaluates as `(writes_enabled=False, writes_expires_at=None)`.

#### Custom Exception & `httpx2` Hook
- **`FireflyWriteBlockedError(Exception)`:** Explicitly inherits from `Exception` — **NOT** `httpx2.HTTPError` and **NOT** `RuntimeError` — so endpoint `except httpx2.HTTPError` blocks cannot silently convert a `403` guard block into a `502 Bad Gateway`. Carries `method: str`, `path: str`, and `message: str`.
- **HTTP Request Hook on `FireflyClient`:**
  - Wired via `httpx2.AsyncClient` `event_hooks={"request": [self._guard_firefly_request]}` both when `_get_client()` instantiates the client and when a custom `client` is injected in `__init__` (deduplicated so a shared/reused client never gets duplicate hooks).
  - Allows read-only methods (`GET`, `HEAD`, `OPTIONS`) unconditionally.
  - Blocks any other method (`POST`, `PUT`, `PATCH`, `DELETE`, etc.) whenever `not self._write_guard.is_write_allowed()` (checking `self._app_env` / global `firefly_write_guard`).
- **Lean Dry-Run Logging:**
  - Before raising `FireflyWriteBlockedError`, logs one `INFO` message on `app.services.firefly` with HTTP method, path + sanitized URL (no query tokens), and decoded request body (JSON/UTF-8, truncated to 4000 characters).
  - **Security invariant:** Request headers (`Authorization`, `FIREFLY_TOKEN`, cookies) are **never** logged.
- **Global FastAPI Exception Handler (`backend/app/main.py`):**
  - Handles `FireflyWriteBlockedError` globally with HTTP `403`:
    ```json
    {
      "detail": "DEV read-only mode: blocked POST /api/v1/transactions — enable Firefly writes in the DEV navbar control to proceed.",
      "code": "FIREFLY_READ_ONLY",
      "method": "POST",
      "path": "/api/v1/transactions"
    }
    ```
- **Async Sync Jobs (`backend/app/services/firefly_sync_jobs.py`):**
  - `_rewrite_single_firefly_transaction` and `_run_firefly_sync_job` catch `FireflyWriteBlockedError` explicitly, surface `exc.message` as the failed transaction/job error, and never mark splits as synced in SQLite.

---

### 3.4 Runtime Environment API (`backend/app/api/v1/environment.py`)

Registered on `api_router` in `backend/app/api/router.py` under prefix `/environment`:

- **`GET /api/v1/environment`**
  - Instant response, zero network calls to Firefly III (so the `DEV` navbar state renders even if Firefly is offline or slow).
  - Response schema `EnvironmentStatusResponse`:
    ```json
    {
      "app_env": "dev",
      "firefly_writes_enabled": false,
      "firefly_writes_expires_at": null,
      "auto_relock_minutes": 15
    }
    ```
- **`PUT /api/v1/environment/firefly-writes`**
  - Request body `FireflyWritesToggleRequest`: `{"enabled": bool}`.
  - When `APP_ENV == "dev"`: updates `firefly_write_guard` and returns `200` with `EnvironmentStatusResponse`.
  - When `APP_ENV == "prod"`: returns `403` (`{"detail": "Firefly write toggle is only available when APP_ENV=dev."}`).

---

### 3.5 Frontend `DEV` Navbar Indicator, Write Popover & Tab Title

Files: `frontend/src/hooks/useDevEnvironment.ts`, `frontend/src/components/DevFireflyControl.tsx`, `frontend/src/components/Navbar.tsx`, `frontend/src/api/client.ts`, `frontend/src/types/index.ts`.

- `api.environment`:
  - `getStatus()` → `GET /api/v1/environment`
  - `setFireflyWrites(enabled: boolean)` → `PUT /api/v1/environment/firefly-writes`
- `useDevEnvironment` hook consumed by `<Navbar />`:
  - Fetches `api.environment.getStatus()` on mount; leaves `prod` layout completely unchanged until loaded and whenever `app_env !== 'dev'`.
  - Sets `document.title = '[DEV] Firefly Companion Hub'` while `app_env === 'dev'` (restoring the previous title on unmount).
  - Drives the live 1-second `MM:SS` countdown from `firefly_writes_expires_at` and automatically calls `api.environment.getStatus()` at `00:00` (retrying on subsequent ticks if server/client clocks skew) to confirm lock state.
  - Exposes `toggleWrites`, `isSubmitting`, `error`, and `clearError`.
- Integrated `DEV` treatment inside `<Navbar />` (no extra sticky banner row, keeping header height unchanged):
  - **Read-only (`firefly_writes_enabled === false`):** 3px `amber-400` top border, amber/orange gradient `FlaskConical` brand icon (with mobile-only `DEV` corner badge), `DEV` pill replacing `Companion`, amber active tabs (`bg-amber-50 text-amber-900`, leaving `Music Orders` rose), and compact right-side `Read-Only` trigger with Firefly connection status dot.
  - **Writes unlocked (`firefly_writes_enabled === true`):** 3px `rose-500` top border, rose brand icon and `DEV` pill, and high-contrast `rose-600` right-side trigger with live `MM:SS` countdown badge.
- `DevFireflyControl` anchored popover (`role="dialog"`, closes on `Escape` with focus restored to trigger and on outside `pointerdown`, clearing stale errors):
  - Shows Firefly III connection status/version (`Firefly <version>` or `Firefly Offline`), explanation of the current write-gate mode, inline `role="alert"` error box if toggling fails, and full-width `Enable Writes (15m)` / `Lock Now` button (disabled while a `PUT` request is pending).

---

### 3.6 Automatic Pre-Migration Backup in `prod` (`backend/app/main.py`)

Inside `run_db_migrations(target_engine=engine, backup_before_upgrade=None)`:
- Default behavior: `backup_before_upgrade = (settings.APP_ENV == "prod")` when `backup_before_upgrade is None`.
- Only applies to file-backed SQLite databases (`not is_memory` and `target_engine.url.drivername.startswith("sqlite")`) that already contain an existing `receipt` table (`has_receipt` is `True`).
- Before calling `command.upgrade(alembic_cfg, "head")`:
  - Inspect current DB revision(s) via Alembic `MigrationContext.configure(conn).get_current_heads()` (treating missing `alembic_version` as `("0001_pre_workbench_baseline",)` after stamping) and compare with `ScriptDirectory.from_config(alembic_cfg).get_heads()`.
  - If `current_heads != script_heads` and `backup_before_upgrade` is `True`:
    1. Create `<db_path.parent>/backups/` if missing.
    2. Write a WAL-safe backup using `sqlite3.connect()` → `src.backup(dst)` into a temp file and atomically move via `os.replace()` to `companion-<YYYYMMDDTHHMMSSZ>-pre-<rev>.db`.
    3. Prune oldest `companion-*.db` files in `backups/` keeping at most `10` (`MAX_PRE_MIGRATION_BACKUPS = 10`).
    4. If creating the backup raises an exception, **abort startup** (do not proceed to `command.upgrade`).
- Normal restarts with no pending migrations, `:memory:` test DBs, and `APP_ENV=dev` create **zero** backups.

---

### 3.7 Host Snapshot Script (`scripts/refresh_dev_from_prod.py`)

Standalone Python 3 stdlib script executed on the Mac-server host inside the `dev` git clone:
- **CLI flags:**
  - `--prod-data PATH`: path to `prod`'s `data/` directory (fallback order: CLI flag → `PROD_DATA_DIR` env var → `PROD_DATA_DIR` key in repo-root `.env`).
  - `--dev-data PATH`: path to `dev`'s `data/` directory (default `<repo_root>/data`).
  - `--db-name NAME`: SQLite filename (default `companion.db`).
  - `--no-receipts`: skip cloning `receipts/`.
- **Safety guardrails (hard fail, exit code 1):**
  - Resolves `prod_data`, `dev_data`, `prod_db`, and `dev_db` via `Path.resolve()`.
  - Refuses to run if `prod_data == dev_data`, either directory contains the other (`is_relative_to`), or `prod_db == dev_db` (catches symlinks/nested/relative paths pointing to `prod`).
  - Refuses to run if `prod_db` does not exist or is not a file.
- **WAL-safe hot SQLite snapshot:**
  - Connects read-only/safely to `prod_db` (`sqlite3.connect(..., timeout=5.0)`) and runs `src.backup(dst)` into a temp file in `dev_data`, atomically replacing `dev_db` via `os.replace`.
  - Removes stale `dev_db-wal` and `dev_db-shm` files from `dev_data` so SQLite opens the fresh snapshot cleanly.
- **Receipts cloning (unless `--no-receipts`):**
  - If `prod_data / "receipts"` exists, resolves its target and replaces `dev_data / "receipts"` (staging inside a temp directory under `dev_data` and preserving `.gitkeep`) using macOS `cp -cRL` (dereferencing symlinks) when `sys.platform == "darwin"` for zero-byte APFS CoW clones, with automatic fallback to `shutil.copytree` if `cp -cRL` returns non-zero (e.g., cross-volume). Never writes inside `prod_data`.
- Prints a concise summary (DB size, receipts mode: `APFS clone (cp -cRL)` / `standard copy` / `skipped`) and reminds the user to restart `dev` backend if already running (`docker compose restart backend`).

---

## 4. Commands

**Local verification (run from repository root before committing / opening PR):**
```bash
python3 scripts/check_version_sync.py
cd backend && uv lock --check && uv run pytest
cd frontend && bun test && bun --bun run build
```

**Mac-server `prod` (separate folder, no git repo):**
```bash
docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d
```

**Mac-server `dev` (git clone on PR branch):**
```bash
python3 scripts/refresh_dev_from_prod.py
docker compose up -d --build
```

---

## 5. Project Structure

```text
docker-compose.prod.yml                          # New: GHCR-based prod stack (ports 5173/8000, ./data)
docker-compose.yml                               # Modified: isolated dev stack (ports 5174/8001, clean build)
.env.example                                     # Modified: document APP_ENV, DEV_FIREFLY_WRITE_TTL_MINUTES, PROD_DATA_DIR, IMAGE_TAG
README.md                                        # Modified: document prod (GHCR) vs dev workflows and snapshot script
docs/designs/isolated_dev_prod_environments.md   # New: this specification
scripts/refresh_dev_from_prod.py                 # New: host WAL-safe SQLite + APFS snapshot script (stdlib only)
backend/app/core/config.py                       # Modified: APP_ENV, DEV_FIREFLY_WRITE_TTL_MINUTES
backend/app/core/environment.py                  # New: FireflyWriteGuard & FireflyWriteBlockedError
backend/app/services/firefly.py                  # Modified: httpx2 request hook write gate + sanitized dry-run logging
backend/app/services/firefly_sync_jobs.py        # Modified: explicit FireflyWriteBlockedError handling
backend/app/api/v1/environment.py                # New: GET /environment & PUT /environment/firefly-writes
backend/app/api/router.py                        # Modified: mount environment.router
backend/app/main.py                              # Modified: 403 exception handler + automatic prod pre-migration backup
backend/tests/test_environment_guard.py          # New: backend unit & API integration tests
backend/tests/test_refresh_dev_from_prod.py      # New: snapshot script & guardrail tests
frontend/src/types/index.ts                      # Modified: EnvironmentStatus type
frontend/src/api/client.ts                       # Modified: api.environment client methods
frontend/src/hooks/useDevEnvironment.ts          # New: dev environment status, [DEV] title, countdown & toggle hook
frontend/src/hooks/useDevEnvironment.test.tsx    # New: Bun + Testing Library hook unit tests
frontend/src/components/DevFireflyControl.tsx    # New: unified Firefly status & write-guard trigger/popover
frontend/src/components/Navbar.tsx               # Modified: integrated DEV styling & DevFireflyControl (prod unchanged)
frontend/src/components/Navbar.test.tsx          # New: Bun + Testing Library Navbar & popover tests
```

---

## 6. Code Style

Follow existing FastAPI / Pydantic v2 / TypeScript strict / Tailwind conventions in the repo. Representative pattern for the HTTP write gate:

```python
READ_ONLY_HTTP_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class FireflyWriteBlockedError(Exception):
    """Raised when a mutating Firefly III request is blocked in DEV read-only mode."""

    def __init__(self, method: str, path: str) -> None:
        self.method = method.upper()
        self.path = path
        self.message = (
            f"DEV read-only mode: blocked {self.method} {self.path} — "
            "enable Firefly writes in the DEV navbar control to proceed."
        )
        super().__init__(self.message)
```

---

## 7. Testing Strategy

- **Backend (`cd backend && uv run pytest`):**
  - `test_environment_guard.py`:
    - `Settings` normalization & bounds validation for `APP_ENV` and `DEV_FIREFLY_WRITE_TTL_MINUTES` (defaults to `prod` / `15`).
    - `FireflyWriteGuard`: `prod` always enabled & rejects toggle; `dev` defaults locked, unlocks with TTL, manual lock resets immediately, monotonic expiration auto-relocks transparently.
    - `FireflyClient` hook: allows `GET` in `dev` read-only; blocks `POST`/`PUT`/`PATCH`/`DELETE` with `FireflyWriteBlockedError`; logs method, URL, and JSON payload at `INFO` while asserting `FIREFLY_TOKEN` / `Authorization` never appear in logs; succeeds once unlocked.
    - FastAPI endpoints: `GET /api/v1/environment`, `PUT /api/v1/environment/firefly-writes` (`200` in `dev`, `403` in `prod`), and `403` JSON error shape on a real write endpoint (e.g. `POST /api/v1/tags`) when blocked.
    - `firefly_sync_jobs.py`: async rewrite marks failure cleanly on `FireflyWriteBlockedError` without recording a false sync.
    - `run_db_migrations`: creates backup in `<db_dir>/backups/` when pending Alembic migrations exist in `prod`, skips backup when already at `head` or in `dev`, prunes to 10 files, and aborts migration if backup fails.
  - `test_refresh_dev_from_prod.py`:
    - Live WAL database backup produces consistent data in `dev` and removes stale `-wal`/`-shm` files.
    - Hard fails when `prod` and `dev` resolve to the same file/directory (including symlinks) or when `prod` DB is missing.
    - Clones `receipts/` preserving `.gitkeep`, respects `--no-receipts`, falls back cleanly if `cp -cR` fails, and reads `PROD_DATA_DIR` from `.env` when `--prod-data` is omitted.
- **Frontend (`cd frontend && bun test`):**
  - `useDevEnvironment.test.tsx`: `computeRemainingSeconds` / `formatCountdown` helpers; disabled in `prod`; silent on initial fetch failure; `dev` read-only + `[DEV]` `document.title` restored on unmount; toggle ON/OFF with countdown; auto-relock on `00:00` with clock-skew retry; API error + `clearError`.
  - `Navbar.test.tsx`: `prod` stays visually unchanged; `dev` amber chrome + `Music Orders` rose exception; popover shows Firefly connected/offline status and closes on `Escape` (restoring focus) and outside `pointerdown`; toggle ON switches to rose chrome with live `MM:SS` countdown pill and `Lock Now` reverts to amber; inline `role="alert"` error clears on close.

---

## 8. Boundaries

- **Always:**
  - Keep `APP_ENV` default as `"prod"` so existing `prod` `.env` files and tests never break.
  - Keep `GET /health` payload identical to existing contract.
  - Never persist `firefly_writes_enabled` to SQLite (restart must always re-lock `dev`).
  - Never log `FIREFLY_TOKEN` or `Authorization` headers in dry-run logs.
  - Run all verification commands locally after the final edit.
- **Ask first:**
  - Changing ports, container names, or GHCR image naming conventions.
  - Adding any third-party Python or npm dependencies (none needed for V1).
  - Modifying `.github/workflows/*` (out of scope for this PR).
- **Never:**
  - Modify or write inside `prod`'s `./data` directory from `scripts/refresh_dev_from_prod.py`.
  - Allow `docker-compose.prod.yml` to build locally or mount source code.
  - Add a `CHANGELOG.md` entry for this internal `chore(env)` PR unless explicitly requested.

---

## 9. Success Criteria

- [ ] `docker-compose.prod.yml` runs `prod` exclusively from GHCR `:latest` (`IMAGE_TAG` overridable) with zero git/build/code bind-mounts and mounts `./data` cleanly.
- [ ] Starting `APP_ENV=prod` with pending Alembic migrations creates a WAL-safe backup in `<db_dir>/backups/` (capped at 10) before upgrading; restarts without pending migrations create no backup.
- [ ] `docker-compose.yml` builds and runs `dev` on ports `5174`/`8001` with `APP_ENV=dev` and completely isolated `./data`, container names, and Compose project name.
- [ ] In `dev`, all Firefly III read requests work out of the box while any non-read request is blocked by default with a `403` error and lean payload log (no token leaked).
- [ ] The `DEV` navbar indicator/popover and `[DEV]` tab title appear only in `dev`, reflect read-only vs 15-minute unlocked countdown accurately, and toggle in memory.
- [ ] `scripts/refresh_dev_from_prod.py` safely snapshots live WAL `prod` DB + receipts into `dev` and blocks overlapping `prod`/`dev` paths.
- [ ] All backend (`pytest`), frontend (`bun test` + `bun --bun run build`), and `check_version_sync.py` checks pass without regressions.

---

## 10. Out of Scope (Deferred)

- **Third `test` Docker stack** — automated `pytest` / `bun test` suites already run isolated in memory.
- **Traefik / Cloudflare tunnel & DNS config** — outside #94; relative `/api/` proxy keeps future 3rd-level subdomain routing compatible.
- **`:main` or per-PR GHCR tags** — `prod` updates only on intentional releases; `dev` builds locally from PR branches.
- **Dedicated UI Dry-Run Inspector** — backend payload logs + clear `403` UI message cover 90% of the need without extra UI surface.
- **Authentication on the `DEV` toggle** — single-user private LAN; in-memory state + 15-min auto-relock suffice.
- **Second Firefly III instance** — explicit infrastructure constraint.

---

## 11. Open Questions

None — all architectural and UX decisions are resolved.

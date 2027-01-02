# Firefly III Companion Hub 🛒✨

A companion web application for **Firefly III** to track SKU-level product prices, multi-dimensional categories, supermarket chains, and eliminate repetitive personal finance workflows.

---

## 🚀 Key Capabilities

1. **Receipt Workbench & Computed Totals**:
   - Dual-mode (spreadsheet-style tabular grid or card stream) receipt entry with real-time computed receipt total from line items and basket discount.
   - Portal-rendered type-ahead item lookup (`ProductCombobox`) with inline canonical item creation (`ItemEditorModal`), requiring only item, quantity/weight, and unit or total price per row.
   - Built-in receipt image attachment preview and local draft autosave in browser storage.
   - 1-click push to Firefly III expanding `N` packaged units into `N` uniform Firefly splits with canonical description, linear Firefly category, and expanded tags (plus optional meal voucher splits up to 8 vouchers per purchase).

2. **Accounts & Chains (Classification, Multi-Types, Sector Tagging & Asset Accounts)**:
   - Instant live lookup and autocomplete across all Firefly III expense accounts without upfront manual mapping.
   - Classify accounts by role (`Local Business`, `Chain Branch`, `E-Commerce`, `Service`, `Music Store`, `Person`, `Unclassified`).
   - Multi-type business modeling (`business_types` array, e.g. `[Bar/Cafe, Tobacconist]`) with automatic retail chain branch inheritance.
   - Sector category tagging (`category`) with zero-maintenance dynamic garbage collection (disappears automatically when unused).
   - **Refund Accounts**: Link a Firefly liability to a single store expense account. Each selector is a searchable combobox that lists only free accounts and matches by name or Firefly ID; the liability selector lists only liabilities whose name starts with "Refund" (case-insensitive). Suggested associations rank cached transaction and receipt evidence first, then use account names as a fallback; you must confirm a suggestion before the mapping is created. From an existing association, change the store, remove the link, or retry an incomplete history import without creating the association again. See [suggested stores for refund accounts](docs/designs/store_refund_account_proposals.md).
   - **People**: Manage first-class `People` profiles (`Accounts & Chains → People`) linking Firefly III `Expense`, `IOU` (`Liability`), and `Margins` (`Revenue`) accounts across currencies (at most one account per type and currency, while keeping Firefly III as the single source of truth), discover and group unlinked accounts read-only via **Smart Suggest**, and attach or create a `Person` inline when classifying an expense account as `Person`.
   - **Asset Accounts & Meal Vouchers**: View live Firefly III balances, classify asset accounts (`Bank Account`, `Cash`, `Digital Credit`, `Investment Account`, `Meal Voucher`, `Standard`), inspect total active balances with a collapsible categorized breakdown, detect voucher balance-multiple discrepancies, and create exact Firefly deposit recharges.

3. **Canonical Items, Hierarchical Firefly Tags & Historical Sync**:
   - Track canonical items (`packaged` multipacks like `6×330ml` or `loose_weight`) with brands, Firefly III categories, and Firefly-ID-backed tags.
   - Model hierarchical tag implications (`Mele → Frutta`) in the companion app, automatically expanding flat tags onto Firefly III splits and powering multi-tag intersection analytics (`Frutta + Bio`).
   - Reconcile historical Firefly transactions via incremental + full sync cache (`Firefly Backlog`), with Chain/Store filters, lazy 3-level `Chain → Store → Individual Splits` drill-down (subset `Link`, `Unlink`, and `Ignore`), scoped alias hints (`store > chain > global`), category & attention counts, and async SSE background rewrite jobs (`firefly_sync_job`).
   - Bookmark a filtered backlog, e.g. `/catalog/backlog?status=linked&cat=Food&q=pear`. Switching sections restores the backlog status, category and search without filtering the products available for linking.
   - With a store refund account linked, incremental sync also looks for edits by **modification date**. It picks up an old purchase moved to the refund account or back to the store. Run one full sync if upgrading a cache without a modification cursor. An incomplete read leaves the previous cursor and cache intact, ready to retry.
   - Full sync and refund-account history reads remove a pushed receipt when Firefly confirms all its current transaction groups are gone. Its lines, linked prices and attachments are removed locally; uncertain legacy prices stay for review. **Back up `data/` with the backend stopped before the first full sync or history read after upgrading.** Incremental sync does not mirror deletions; partial receipt deletions are not implemented yet. See [deletion mirroring](docs/designs/firefly_deletion_mirroring.md).
   - When a full sync or refund-account history read confirms that a split in a merged voucher/card purchase was deleted, the companion removes the combined price and the deleted split. The remaining splits count as separate purchases at their original prices.
   - Catalog price history and tag analytics exclude an imported purchase from its original period once its journal is redirected to a linked refund account. For a merged voucher/card purchase, redirecting one part suspends the **whole purchase**; it is a confirmed return only when every member is observed at the same refund account. A later reimbursement is not another purchase or adjustment. Removing the association restores ordinary reporting without deleting prices, product links or merges.
   - Receipt pushes track which Firefly journals belong to each line. Returning a EUR 10 line on a EUR 40 receipt leaves EUR 30 in spending, without changing the archived EUR 40 total. For older receipts, an unambiguous match is automatic. If several lines could match, open **Products & Prices → Firefly Backlog → Receipt reviews**, compare the candidate line IDs and prices, and confirm the returned line. Only those candidates are held out pending your choice. The choice is local and survives a refresh; partial voucher/card returns are listed separately without a line selector. The same list shows **leftover prices**: a store, day and product with more legacy prices than receipt lines. Tick up to the leftover count and confirm to delete them from the price history; if the prices changed meanwhile, the server rejects the deletion and the list reloads. See the [refund review API](docs/designs/store_refund_accounts.md#refund-review-api).
   - For a receipt-line partial refund, open **Products & Prices → Firefly Backlog → Receipt reviews**, identify the line by its ID, quantity and original total, then choose the displayed checkout or net unit price. Neither choice is preselected. Spending reflects all confirmed refunds; price history deducts only those confirmed as net. The saved receipt is unchanged. **None of these** is available only for historical purchases, not receipt lines. See the [partial-refund API](docs/designs/store_refund_partial_refunds.md#confirmation-api).
   - If you return some whole units of a receipt line, open **Products & Prices → Firefly Backlog → Receipt reviews**. The case shows **N of M units returned**; choose **Confirm returned units** to deduct the returned units from spending at their receipt price, without changing the kept units' price. There is no checkout/net choice. If the set changes before confirmation, refresh the reviews and confirm the updated count. See the [review API](docs/designs/store_refund_partial_refunds.md#confirmation-api).
   - Edit historical purchase quantity, unit (`g`/`kg`/`ml`/`l`/`pcs`), discount flag, and regular price strictly locally via `SplitPriceEditor` (`PATCH /api/v1/prices/{id}`) with a bidirectional `Quantity ↔ €/unit` calculator across both the `Missing & To Review` backlog queue and Catalog Item Price History (`missing` / `needs_review` / `verified` lifecycle preventing sync overwrites of verified rows), and manually merge/unmerge historical meal-voucher split entries (`POST/DELETE /api/v1/prices/merge`) inside Catalog Item Price History (with price sorting and subtle same-trip grouping) so they count as one purchase in analytics while remaining separate on Firefly III.
   - In **Catalog Items → History → Edit**, correcting the weight of a linked receipt line keeps the amount paid fixed. For example, correcting 0.5 kg to 1 kg on a €5 purchase changes the rate from €10/kg to €5/kg without changing the receipt or Firefly.
   - Automatic unit price normalization (€/kg, €/L, €/pc) and **Deal Scoring** against historical baselines.

4. **Smart Workflows**:
   - **Shared Subscriptions (Spotify & iCloud+)**: Configure monthly totals, share weights, personal expense destinations, optional Firefly Bills, Apple/digital credit accounts, categories, tags, and `People` co-subscribers (`EUR` `IOU`) directly from the UI; Quick Add proposes the Italian billing month (`+0` for Spotify, `+1` for iCloud+, always editable) and live Apple balance, renders an interactive cent-accurate split preview with clickable `-0.01 €` rounding relocation, supports 1–2 transaction mixed credit + fallback card execution, guards against duplicates, remembers the last fallback card, and supports one-off monthly overrides.

5. **Music Orders (Track Purchases & Historical Recognition)**:
   - Bind expense accounts for **Beatport**, **Traxsource**, **Qobuz**, and **Bandcamp** to the `Music Store` role so their transactions stay isolated from the grocery `Firefly Backlog`.
   - Enter single- or multi-track purchases on the dedicated `Music Orders` page using a unified track-by-track editor (with equal or proportional cent-accurate EUR distribution), plus optional bulk receipt pre-fill (copy-paste or `.rtf`/`.txt`/`.eml` upload) for Beatport and Traxsource.
   - Sync existing `DJ` + `Track` orders from Firefly III idempotently in read-only mode and manage exclusions locally alongside newly created orders.

### Navigation and iPhone Home Screen

Opening `/` takes you to **Al Volo** if the window is at most 767 px wide or if it's at most 500 px high with a coarse primary pointer (for example, a phone in landscape). Otherwise it opens **Receipt Workbench**. Rotating or resizing the screen won't move you to another page. Bookmark `/workbench` or `/al-volo` to choose your own starting page.

**Al Volo** provides instant product price, unit-rate (`€/kg`, `€/L`, `€/pc`), and Deal Score lookup with a `Deals only` filter, a lazy **History** view, a **Buoni Pasto** calculator sheet in the header for balance checks and checkout split math, plus quick links to **Receipt Workbench**, **Full Catalog**, and **All Workflows**. Navigation adapts to the viewport: phones (and short touch-first landscape screens) use a 4-tab bottom bar (**Al Volo**, **Catalogo**, **Conti**, and **Altro** for **Receipt Workbench**, **Abbonamenti & Workflows**, **Music Orders**, and **Sync History**) that hides while the software keyboard is open; narrow desktop windows (`768–1023px`) show a `64px` icon rail with tooltips; wide desktop screens (`>=1024px`) show a collapsible `220px` sidebar whose state is remembered locally. The main navigation remembers each section's last tab and URL filters. Select the active section again to return to its default tab and clear those filters. After a reload, the app remembers only the tab and filters in the current URL.

In **Buoni Pasto**, **My vouchers** uses the selected meal-voucher account's fixed unit value and available count. If you have several accounts, the most frequently used one in synced Firefly purchases is selected first. **Generic vouchers** lets you enter a different value and optionally a number of available vouchers. Leave it blank for no limit on owned vouchers, or enter zero for none. This mode also works without an account or while balances are unavailable. Both modes cap usage at 8 vouchers per purchase (matching the Receipt Workbench and receipt APIs), while owned balances and recharges remain uncapped. **Max** fits whole vouchers into the cart total, availability, and that 8-voucher limit. Both modes are simulations and never post to Firefly. Enter amounts with a comma or dot and at most two decimal places.

The number on **Altro** (mobile) or **Products & Prices** (desktop) shows unacknowledged sync errors in red, otherwise active jobs in blue. The Workbench grid adapts to the space beside the sidebar without clearing the line being entered.

On iPhone, open the production site over HTTPS in Safari, sign in and choose **Share → Add to Home Screen**. The manifest requests a standalone launch at `/al-volo`. There is no service worker or offline mode.

### Browser storage

Only categories, the full tag list and tag relationships are restored from the local query cache (snapshots up to 24 hours old). Accounts, balances, people and product searches need a network connection after a reload. Receipt drafts and their attachments are stored separately on this device. Clearing site data also deletes unsaved drafts and attachments.

If your session expires, **Sign in again** becomes available once receipt submission and attachment writes finish. It saves pending receipt edits before reloading the current URL. Interrupted writes are not retried automatically.

- If the draft can't be saved, the page stays open. Check device storage and try again.
- If another tab changed the saved receipt, cancel to review your edits or confirm to reload the saved copy and discard this tab's edits.
- If an attachment change couldn't be saved, continuing requires separate confirmation and loses that change.

The bundled Nginx proxy sends `Cache-Control: no-store` for API responses and `Referrer-Policy: no-referrer` for all responses. Bookmarked filters and searches are still part of the URL and browser history.

### Security headers and layer ownership

The bundled [`frontend/nginx.conf`](frontend/nginx.conf) defines all response headers at `server` scope with `always` (and no `add_header` directives inside `location` blocks), so HTML, the web manifest, static assets, proxied `/api/` responses, and error pages inherit them consistently without changing authentication, cookies, or backend CORS.

| Header | Direct Nginx (`dev` / LAN) | Proxied HTTPS `prod` (reverse proxy + Authelia) |
| --- | --- | --- |
| `Content-Security-Policy` | **Bundled Nginx**: `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'` | **Bundled Nginx** (pass-through; preserves same-origin scripts/API/SSE/manifest, `data:` SVG favicon, `blob:` local receipt previews, and positioned popup inline styles) |
| `X-Content-Type-Options` | **Bundled Nginx**: `nosniff` | **Reverse proxy** overwrites identically (`nosniff`) via `Header.Set` without duplicating; **Authelia** sets `nosniff` on its own `302`/`401` auth responses |
| `X-Frame-Options` | **Bundled Nginx**: `SAMEORIGIN` (aligned with `frame-ancestors 'self'`) | **Reverse proxy** overwrites identically (`SAMEORIGIN`) without conflicting; **Authelia** sets `DENY` on its own `302`/`401` auth responses |
| `Referrer-Policy` | **Bundled Nginx**: `no-referrer` | **Bundled Nginx** on app responses; **Authelia** owns its own `Referrer-Policy` on `302`/`401` auth responses |
| `Cache-Control` | **Bundled Nginx**: `no-store` on `/api/`, `public, max-age=31536000, immutable` on `200`/`206`/`304` `/assets/`, `no-cache` on HTML, manifest, and errors | **Bundled Nginx** |
| `Strict-Transport-Security` (and proxy-managed legacy headers such as `X-XSS-Protection`) | Not emitted (HTTP) | **External reverse proxy** (e.g. Traefik) on HTTPS `prod` |
| `Permissions-Policy` | Not emitted | **Authelia** on `302`/`401` auth responses |
| CORS (`Access-Control-*`) and API media types | **FastAPI backend** (`backend/app/main.py`, unchanged) | **FastAPI backend** (`backend/app/main.py`, unchanged) |

---

## 📂 Project Structure

```
my-firefly/
├── backend/                  # Python 3.13 + FastAPI + SQLModel
│   ├── app/
│   │   ├── api/v1/           # REST endpoints (companies, products, prices, firefly, firefly_sync, analytics, shared_subscriptions, receipts, accounts, asset_accounts, categories, music_orders, people, environment)
│   │   ├── core/             # Configuration, runtime environment write guard, version loading & SQLite connection
│   │   ├── models/           # SQLModel domain models (Company, AccountMetadata, AssetAccountMetadata, Product, Price, SplitMergeGroup, Tag, TagImplication, ItemFireflyAlias, FireflySyncedSplit, FireflySyncJob, Receipt, MusicOrder, Person, PersonAccountLink, SharedSubscription, SharedSubscriptionMember)
│   │   ├── services/         # Firefly III client, backlog & async Firefly sync job workers, taxonomy DAG, voucher math, price normalization & music parsers
│   │   └── main.py           # FastAPI entrypoint
│   ├── pyproject.toml
│   ├── uv.lock
│   └── Dockerfile
├── frontend/                 # TypeScript + React + Vite + Tailwind CSS
│   ├── public/               # Web app manifest and Home Screen icons
│   ├── src/
│   │   ├── App.tsx           # Root providers
│   │   ├── router.tsx        # Routes, deep links and section navigation
│   │   ├── api/client.ts     # Typed API client and session-expiry detection
│   │   ├── components/       # UI components, shared controls and session banner
│   │   ├── context/          # Environment, Firefly sync jobs and receipt draft
│   │   ├── hooks/            # SSE client, route search and UI hooks
│   │   ├── lib/              # Query cache, invalidation, section memory and viewport rules
│   │   ├── pages/            # Al Volo, Workbench, Accounts, Catalog, Workflows and Music
│   │   └── types/            # TypeScript interfaces
│   ├── nginx.conf            # SPA fallback, security/cache headers and API/SSE proxy
│   ├── package.json
│   ├── bun.lock
│   ├── vite.config.ts
│   └── Dockerfile
├── docs/
│   ├── decisions/            # Architecture Decision Records (ADRs)
│   └── designs/              # Architectural design specifications & sitemap
├── scripts/
│   ├── check_pr_policy.py       # CI guard for PR titles, frozen versions & CHANGELOG.md structure
│   ├── check_version_sync.py    # CI guard ensuring unified manifest versions
│   ├── refresh_dev_from_prod.py # Hot WAL-safe SQLite + APFS prod-to-dev snapshot helper
│   ├── release_changelog.py     # Extracts & promotes curated CHANGELOG.md notes
│   ├── report_ci_failure.py     # Reports CI/Release failures and job timeouts on main
│   └── verify.py                # Runs local CI checks without Docker
├── AGENTS.md                 # Repository rules for coding agents (PR titles & changelog)
├── CHANGELOG.md              # Curated release notes (Keep a Changelog format)
├── releaserc.toml            # python-semantic-release v10 configuration
├── data/                     # Persistent storage (SQLite & Receipts)
├── docker-compose.prod.yml   # Production stack using immutable GHCR linux/arm64 images
├── docker-compose.yml        # Isolated dev stack (local clean build, Firefly read-only guard)
└── .env                      # Firefly URL, token & environment configuration
```

---

## 📖 Architecture & Design Specifications

All significant architecture decisions, domain models, and RFCs are maintained in [`docs/designs/`](docs/designs/) and [`docs/decisions/`](docs/decisions/):

- [Design Documents Sitemap](docs/designs/SITEMAP.md)
- [Receipt Workbench & Price Analytics](docs/designs/receipt_workbench_and_price_analytics.md)
- [Live Firefly Store Lookup & Optional Companies](docs/designs/live_firefly_stores_and_optional_company.md)
- [Expense Account Classification & Category Tagging](docs/designs/expense_account_classification_and_category_tagging.md)
- [Meal Voucher Asset Accounts & Recharge](docs/designs/meal_voucher_asset_accounts.md)
- [Maximum 8 Meal Vouchers per Purchase](docs/designs/max_8_vouchers_per_purchase.md)
- [Asset Account Types & Categorized Balance Totals](docs/designs/asset_types_and_total_balances.md)
- [Canonical Items, Hierarchical Firefly Tags & Historical Sync](docs/designs/canonical_items_hierarchical_tags_and_firefly_sync.md)
- [Asynchronous Firefly Sync Jobs & Progress Tracking](docs/designs/firefly_sync_async_jobs.md)
- [Sync Job Banner Auto-Expiry, Bulk Dismiss & Sync History Drawer](docs/designs/firefly_sync_job_visibility_and_history.md)
- [Granular Firefly Backlog Reconciliation & Verified Split Pricing](docs/designs/granular_firefly_split_reconciliation.md)
- [Loose-Weight Paid Price in Receipt Workbench](docs/designs/loose_weight_paid_price_workbench.md)
- [Historical Meal-Voucher Split Merging & Price History Grouping](docs/designs/voucher_split_price_merge.md)
- [First-Class Person Entity & Multi-Currency Firefly Account Linking](docs/designs/people_entity_and_account_linking.md)
- [Shared Subscriptions in Quick Workflows (Spotify & iCloud+)](docs/designs/shared_subscriptions_quick_workflows.md)
- [Isolated `prod` (GHCR) & `dev` Environments with Firefly Read-Only Guard](docs/designs/isolated_dev_prod_environments.md)
- [Mobile ("Supermarket Mode") & Desktop UX Rethink](docs/designs/mobile_and_desktop_ux_rethink.md)
- [ADR-001: Multi-Type Business Modeling and Dynamic Category Tagging](docs/decisions/ADR-001-multi-type-business-modeling-and-dynamic-categories.md)
- [ADR-002: Unified Application Versioning and On-Demand Semantic Releases](docs/decisions/ADR-002-unified-versioning.md)
- [ADR-003: Frontend UI Stack Modernization, Accessible Primitives, and Manifest-Only iOS PWA](docs/decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md)

---

## 🏷️ Versioning & Releases

The application uses unified (lockstep) SemVer across backend and frontend, starting at `0.1.0`:
- **Backend**: reads `project.version` from `backend/pyproject.toml` and exposes it in `GET /health` (`version` field) and the OpenAPI schema (`/docs`, `/api/v1/openapi.json`).
- **Frontend**: injects `version` from `frontend/package.json` at build time and displays it in the footer (`Firefly III Companion Hub vX.Y.Z`).
- **CI Guard**: `scripts/check_version_sync.py` runs in CI to ensure `backend/pyproject.toml`, `backend/uv.lock`, and `frontend/package.json` never drift out of sync.
- **PR Policy**: [`pr-policy`](.github/workflows/pr-policy.yml) runs `scripts/check_pr_policy.py` on every pull request (re-running when its title, labels or draft state change). It requires a Conventional Commit title, rejects manual manifest version edits and changes to released `CHANGELOG.md` sections, restricts `## [Unreleased]` to `### Added`, `### Changed`, `### Fixed` and `### Removed`, and requires a `## [Unreleased]` update for `feat`, `fix`, `perf` and breaking PRs once they are ready for review.
- **Curated Changelog**: User-facing changes are recorded under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) per [AGENTS.md](AGENTS.md).

### Cutting a Release (On-Demand)
1. Go to GitHub **Actions → Release → Run workflow** on `main` (enable `dry_run: true` to validate GitHub App token generation, manifest sync, and render an explicit **Release Preview** of the computed version and curated release notes in the Job Summary without committing or tagging; or set `force` to override).
2. [`python-semantic-release`](releaserc.toml) authenticates using a short-lived installation token generated from the repository's GitHub App (`RELEASE_APP_CLIENT_ID` variable and `RELEASE_APP_PRIVATE_KEY` secret, added to the `main` Ruleset bypass list with **Always**), computes the SemVer bump strictly from Conventional Commit PR titles (`parse_squash_commits = false`: `fix:` → patch, `feat:` → minor), promotes `CHANGELOG.md` `## [Unreleased]` via `scripts/release_changelog.py`, bumps `backend/pyproject.toml`, `backend/uv.lock`, and `frontend/package.json`, pushes the release commit and `vX.Y.Z` tag, and publishes a GitHub Release with the curated notes.
3. For real releases (`dry_run: false` when a new version is published), the `publish-images` job runs on `ubuntu-24.04-arm` from the new `vX.Y.Z` Git tag, building and pushing `linux/arm64` Docker images to GHCR (`ghcr.io/fabriziocacicia/my-firefly-backend` and `ghcr.io/fabriziocacicia/my-firefly-frontend`, tagged `:X.Y.Z` and `:latest`; never published on `:main`).
4. Update your home server (`prod` stack via GHCR, no git clone needed):
   ```bash
   docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d
   ```
   When pending Alembic migrations exist and `APP_ENV=prod`, the backend automatically creates a WAL-safe SQLite backup under `./data/backups/` (keeping the newest 10) before upgrading the schema.

---

## 🛠️ Quick Start

### Option 1: Running with Docker Compose (OrbStack on M1 Mac)

The repository supports running **`prod`** and **`dev`** side by side on the same host with completely isolated ports, container names, and SQLite/receipt directories.

#### Production (`docker-compose.prod.yml` — GHCR `linux/arm64` images, no git clone required)

1. In a dedicated directory (e.g. `~/my-firefly-prod/`), place `docker-compose.prod.yml`, a `.env` file (with `FIREFLY_URL` and `FIREFLY_TOKEN`), and your `./data` directory.
2. Pull and start the release containers:
   ```bash
   docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d
   ```
   *(One-time transition from the legacy single-stack `docker-compose.yml`: run `docker compose down` once in the old directory first to free ports `5173`/`8000` while preserving `./data`.)*
3. Open your browser:
   - **Frontend UI**: [http://localhost:5173](http://localhost:5173)
   - **Interactive API Docs (Swagger)**: [http://localhost:8000/docs](http://localhost:8000/docs)
4. Read the backend logs with `docker logs firefly_companion_prod_backend`. To pin or roll back both services, set `IMAGE_TAG=X.Y.Z` in `.env` before pulling. Images through `0.4.0` were published with a `v` prefix (e.g. `IMAGE_TAG=v0.4.0`); keep that prefix unless the numeric tag is available for both images.

#### Development (`docker-compose.yml` — local PR builds with Firefly Read-Only Guard)

1. In a separate git clone directory, create `.env` from `.env.example`:
   ```bash
   cp .env.example .env
   ```
2. Set `FIREFLY_URL`, `FIREFLY_TOKEN`, and `PROD_DATA_DIR` (pointing to your `prod` `./data` folder) in `.env`.
3. Optionally refresh `dev`'s `./data` with a hot WAL-safe snapshot of `prod` (uses APFS copy-on-write `cp -cRL` on macOS for receipts, or pass `--no-receipts`):
   ```bash
   python3 scripts/refresh_dev_from_prod.py
   ```
4. Build and start the isolated `dev` containers:
   ```bash
   docker compose up -d --build
   ```
5. Open your browser:
   - **Frontend UI (`[DEV]` shell indicator)**: [http://localhost:5174](http://localhost:5174)
   - **Interactive API Docs (Swagger)**: [http://localhost:8001/docs](http://localhost:8001/docs)
6. In `APP_ENV=dev`, mutating Firefly III calls (`POST`/`PUT`/`PATCH`/`DELETE`) are blocked by default with HTTP `403`, lean dry-run payloads are logged to `docker logs firefly_companion_dev_backend`, and the `DEV` sidebar/top-bar control lets you temporarily unlock Firefly writes for 15 minutes (in memory, resets on restart).

> **Logging (`LOG_LEVEL`):** The companion's own log lines carry a timestamp, level, and logger name. Their minimum level comes from `LOG_LEVEL` in `.env` (default `INFO`; also `DEBUG`, `WARNING`, `ERROR`, `CRITICAL`) and takes effect after restarting the stack.

---

### Option 2: Running Locally (Development Mode)

#### 1. Backend (Python 3.13 + `uv`):
```bash
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000
```

#### 2. Frontend (Bun + TypeScript):
```bash
cd frontend
bun install
bun --bun run dev
```
Open [http://localhost:5173](http://localhost:5173).

## Running the CI checks locally

[CI](.github/workflows/ci.yml) runs four independent checks on Ubuntu for pull
requests targeting `main` and pushes to `main` (including native `linux/arm64`
`docker-build` checks with `push: false` for both `backend` and `frontend` on
`ubuntu-24.04-arm`). None of the checks need Firefly credentials or a running
Firefly instance. The separate [PR policy](.github/workflows/pr-policy.yml)
workflow checks each pull request's title, manifest versions and `CHANGELOG.md`.
When `CI` or `Release` fails or a job times out on `main` (`push` or `workflow_dispatch`),
[Report main CI failure](.github/workflows/ci-failure-issue.yml) runs
`scripts/report_ci_failure.py` to open a `ci-failure` issue (or comment on the
matching open issue by failure fingerprint). GitHub can mark a timeout as
`cancelled`, so the reporter checks job annotations for the execution time
limit and ignores manual and concurrency cancellations. Repeated timeouts
are grouped by workflow and job, separately from other failures.
Because `workflow_run` has no failure-only activity type, the workflow fires on
every completion and green runs appear as skipped with 0 runner minutes.

**Before committing or opening a PR**, run the non-Docker checks in one command:

```bash
python3 scripts/verify.py
```

The [runner](scripts/verify.py) uses the Python standard library, Git, uv and Bun.
On a fresh checkout, run `uv sync --frozen` in `backend/` and
`bun install --frozen-lockfile` in `frontend/` first. From another directory, pass the path
to the script (e.g. `python3 ../scripts/verify.py` from `backend/`).
It checks version sync and the parts of the PR policy that need no pull request:
manifest versions unchanged since the merge base with `main` and, when
`CHANGELOG.md` changed, its structure. Then it checks both suites. An unchanged,
empty `[Unreleased]` section is valid after a release.

For quicker feedback during development, choose **one** scope:

- `--backend` or `--frontend`: run just that suite, plus the common checks.
- `--changed`: select suites from the branch diff since the merge base with
  `origin/main` (local `main` only when `origin/main` is missing), plus staged,
  unstaged and non-ignored untracked files.
  Changes under `backend/` and `frontend/` select their respective suites.
  `README.md`, `AGENTS.md`, `docs/` and `CHANGELOG.md` alone need only the common
  checks. Shared or unknown paths (including `scripts/` and CI) select both.
  Without a unique merge base, the runner warns, runs both suites in this mode and
  the PR policy compares only local changes with `HEAD`.

By default the runner stops at the first failure. Add `--keep-going` to continue.
The summary reports timings and explains skipped checks. Exit status is `0` on
success or `1` on failure.

**Individual CI commands** (start each block at the repository root):

**Version sync** (Python 3):

```bash
python3 scripts/check_version_sync.py
```

**PR policy** (Python 3; CI also passes `--event "$GITHUB_EVENT_PATH"` to check
the PR title and the `CHANGELOG.md` entry):

```bash
python3 scripts/check_pr_policy.py --base "$(git merge-base origin/main HEAD)"
```

**Backend** (Python 3.13, uv 0.13.6):

```bash
cd backend
uv lock --check
uv sync --frozen
uv run pytest
```

`uv lock --check` rejects a stale lockfile; `uv sync --frozen` installs from it
without updating it.

**Frontend** (Bun 1.4.5):

```bash
cd frontend
bun install --frozen-lockfile
bun install --lockfile-only
git diff --exit-code -- bun.lock
bun test
bun --bun run build
```

Bun's frozen install can accept a changed dependency constraint if the locked
version still satisfies it. The extra lockfile check reports those changes
before the test suite runs. Unlike the manual commands above, the runner
regenerates `bun.lock` in a temporary directory and compares the bytes without
rewriting your working copy.

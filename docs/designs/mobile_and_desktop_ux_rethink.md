# Spec: Mobile ("Supermarket Mode") & Desktop UX Rethink — V1

- **Issue:** [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)
- **Idea One-Pager:** [`docs/ideas/issue-123-ux-and-ui-stack-rethink.md`](../ideas/issue-123-ux-and-ui-stack-rethink.md)
- **Architecture Decision Record:** [`docs/decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md`](../decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md)
- **Design PR:** [#132](https://github.com/fabriziocacicia/my-firefly/pull/132)
- **Deferred Backlog Issues:** [#129](https://github.com/fabriziocacicia/my-firefly/issues/129) (`Omnibox ⌘K`), [#130](https://github.com/fabriziocacicia/my-firefly/issues/130) (`Quick Snap Draft`), [#131](https://github.com/fabriziocacicia/my-firefly/issues/131) (`OLED Dark Mode`)
- **Status:** In progress. M1 merged in [#135](https://github.com/fabriziocacicia/my-firefly/pull/135). Sections 4.1–4.5 describe the M2 foundation in [#136](https://github.com/fabriziocacicia/my-firefly/pull/136); M3–M6 are planned work, not features of M2.

---

## 1. Objective & Scope

### Problem & Measured Baseline (Before M1)
Auditing `my-firefly` live across real dataset scale (`68` catalog items, `2,867` Firefly backlog splits, `285+` tags, `298` expense accounts, `27` chains, `61` people, `30` asset accounts, `2` shared subscriptions, items with `100+` historical prices) exposed structural UX failures across every viewport:

- **iPhone 16 Pro Max (`440 × 956` portrait / `956 × 440` landscape):**
  - Top `Navbar` (`68px` tall, `298px` scrollable container vs `~460px` buttons) clips `Workflows` and hides `Music` offscreen with no scroll affordance and `32px`-tall touch targets (`<44px` HIG).
  - Default landing is `Receipt Workbench`, where `WorkbenchHeader` fills `y=92..945px` (`1.01–1.10` screenfuls before the first item input, duplicating `Receipt Total`) and `TabularDataGrid` overflows to `749.8px`, crushing `Price (€)` to `18px`.
  - Audited `<input>`/`<select>` controls use `12px`/`14px`, triggering iOS Safari auto-zoom on tap.
  - `Products & Prices` sub-tabs overflow horizontally; `Tag Analytics` renders `285+` uncollapsed tag pills pushing controls down to `y=2994.5px` (`~3.13` screenfuls).
- **Narrow Desktop (`768–900 × 800`):**
  - `Navbar` clips/scrolls horizontally at both `768px` and `900px`.
  - `Accounts & Chains` at `900px` crushes the search input beside filter pills to a `~44px` icon-only sliver; `Receipt Workbench` at `768px` truncates `Purchase Date` and clips `+ Add` / `ACTIONS`.
- **Wide Desktop (`1440 × 900`):**
  - `WorkbenchHeader` occupies `340.5px` (`48%` of above-the-fold height).
  - Switching top-level tabs unmounts pages, wiping sub-tab/search state and re-firing 6–8 network requests on return.
  - `PriceHistoryModal` (`max-w-3xl`, `768px`) leaves `~47%` of screen width empty while showing only `1` row of `100+` recorded prices below the chart.

### User & Deployment Context
- **User:** Single power user operating in two distinct modes:
  - **iPhone 16 Pro Max** (in-store on cellular or on the fly, via `prod` behind Traefik HTTPS + **Authelia**, primarily as an installed Home Screen PWA).
  - **Desktop** (narrow split windows and wide monitors for receipt capture, analytics, backlog reconciliation, and account management).
- **`dev` stack:** Isolated local build environment with `FireflyWriteGuard` (default read-only, 15-minute in-memory write unlock). Day-to-day iPhone PWA installation targets `prod` only; `[DEV]` controls must remain prominent in-app whenever `APP_ENV=dev`.

### V1 Goals
1. **100% Feature Parity, Adaptive Priority:** Every feature remains accessible without horizontal overflow on both iPhone 16 Pro Max and Desktop (no stripped "lite" mobile app).
2. **Instant One-Thumb Mobile Experience (`Al Volo`):** Land mobile users directly on fast cached **Price & Deal Score lookup** + **Meal Voucher balance/split helper**, pushing monthly/desktop tasks (`Spotify/iCloud+`, `Receipt Workbench`, `Music Orders`, `Sync History`) cleanly into the `Altro` drawer.
3. **Zero-Overflow, Context-Preserving Desktop Cockpit:** Eliminate horizontal nav scrolling at every width, preserve active sub-tab/filter/search state per section, replace narrow centered price modals with `100dvh` wide side-drawers (`← / →` navigation), and recover vertical space in `Receipt Workbench` with an optional side-by-side attachment viewer.
4. **Real-Scale Ergonomics & Authelia Resilience:** Replace `285+` tag-pill walls with a virtualized Smart Tag Filter, adopt `"Precision Light"` dual density (`16px` touch inputs, `inputMode="decimal"`, `>=44px` targets, `tabular-nums`), and handle expired Authelia sessions gracefully without losing local drafts.

---

## 2. Capability Map & Phased PR Breakdown

Because this initiative spans toolchain upgrades, foundation libraries, shell/navigation, a read-only backend endpoint, and multiple page surfaces, implementation is decomposed into **6 concern-segregated, squash-merged PRs**:

| Module ID | PR Type & Title Scope | Responsibility | Depends On |
|---|---|---|---|
| `m1-toolchain-upgrade` | `build(frontend): upgrade React 19.2, Tailwind CSS 4, and Vite 8/7` | Behavior-preserving upgrade to `React 19.2.x`, `Tailwind CSS 4.x` (`@tailwindcss/vite`), and `Vite 8.x` (fallback `7.x` if Alpine `musl` ARM64 hits friction); update `frontend/Dockerfile` (`COPY`) and verify lockfile + CI. | — |
| `m2-foundation-pwa-auth` | `feat(frontend): add Base UI, TanStack Router/Query, Authelia guard, and PWA manifest` | Install `@base-ui/react`, `@tanstack/react-router`, `@tanstack/react-query` (+ `persist-client`), `@tanstack/react-virtual`; run `happy-dom` verification spike & update `AGENTS.md`; upgrade `PortalSelect` internals; wire code-based router, persisted query cache, root `<DevEnvironmentProvider>` & `<FireflySyncJobsProvider>`, Authelia `401` guard + `<SessionExpiredBanner>`, manifest-only PWA + PNG icons + `nginx.conf` hardening. | `m1-toolchain-upgrade` |
| `m3-adaptive-shell-ergonomics` | `feat(ux): replace horizontal navbar with adaptive shell and dual-density styling` | 4-tab Mobile Bottom Bar (`Al Volo`, `Catalogo`, `Conti`, `Altro` drawer) with `visualViewport` keyboard auto-hide & full safe-area insets; `64px` Icon Rail (`768–1023px`); `220px` collapsible Sidebar (`>=1024px`); collision-aware `[DEV]` & Firefly status chrome; `"Precision Light"` CSS (`@media (pointer: coarse)` `16px` inputs, `inputMode="decimal"`, `tabular-nums`, compact headers). | `m2-foundation-pwa-auth` |
| `m4-supermarket-al-volo` | `feat(ux): add mobile Al Volo price check and shared meal-voucher helper` | Read-only backend `GET /api/v1/prices/summary` reusing Python refund/median logic; extract shared `<MealVoucherSplitterCard>` from `WorkflowsPage`; build `/al-volo` instant cached price/deal search with `MealVoucherDrawer` adaptive sheet for meal-voucher balance/splits. | `m3-adaptive-shell-ergonomics` |
| `m5-catalog-drawers-tag-picker` | `feat(catalog): add wide PriceHistory drawer and virtualized Smart Tag Filter` | Convert `PriceHistoryModal` to full-height `100dvh` (`720–800px` desktop) Base UI Drawer with `← / →` navigation and progressive rows (`30` initial + `"Show all"`); replace `285+` tag-pill walls in `CatalogPage` and `CatalogAnalyticsTab` with virtualized `SmartTagFilterBar`; add `@container` rules to Catalog/Analytics/Backlog. | `m3-adaptive-shell-ergonomics`, `m4-supermarket-al-volo` |
| `m6-workbench-accounts-polish` | `feat(workbench): compact Workbench header, in-app attachment viewer, and remaining polish` | Collapsible 1-line summary `WorkbenchHeader`; in-app `ReceiptAttachmentViewer` (pre-fetched Blob for Share/Close on iOS PWA + side-by-side desktop pane `>=1280px`); automatic `CardStreamView` on mobile-shell; `@container` fixes for `ExpenseAccountsTab` (`768–900px` search/filter bar), `MusicOrdersPage`; migrate remaining modals cleanly to Base UI; final `README.md` / `CHANGELOG.md` sync. | `m3-adaptive-shell-ergonomics`, `m5-catalog-drawers-tag-picker` |

**Build order:** `m1-toolchain-upgrade` → `m2-foundation-pwa-auth` → `m3-adaptive-shell-ergonomics` → `m4-supermarket-al-volo` → `m5-catalog-drawers-tag-picker` → `m6-workbench-accounts-polish`.

---

## 3. Tech Stack & Commands

### Target Frontend Stack (`ADR-003`)
- **Core:** `react@^19.2`, `react-dom@^19.2`, `typescript@^5.9`, `lucide-react` (React 19 compatible release), `clsx`, `idb-keyval@^6.2.1`
- **Build & CSS:** `vite@^8` (fallback `vite@^7`), `@vitejs/plugin-react`, `tailwindcss@^4`, `@tailwindcss/vite`
- **UI Primitives:** `@base-ui/react@^1` (`Dialog`, `Drawer`, `Combobox`, `Select`, `Popover`, `Tabs`)
- **Routing, State & Virtualization:** `@tanstack/react-router`, `@tanstack/react-query@^5`, `@tanstack/react-query-persist-client@^5` with a custom `idb-keyval` persister, `@tanstack/react-virtual@^3` (M2 verification spike; tag picker in M5)
- **Testing:** `bun test` (`bun 1.4.5`), `@happy-dom/global-registrator@^21.0.4`, `@testing-library/dom@^10.4.2`, `@testing-library/react@^16.3.3`

### Backend Stack (Unchanged)
- Python `3.13`, FastAPI, SQLModel, SQLite (WAL mode), `uv` (`0.13.6`), `pytest`.

### Commands
```bash
# Full local CI suite (run before every commit / PR)
python3 scripts/verify.py

# Scoped iteration checks
python3 scripts/verify.py --frontend
python3 scripts/verify.py --backend
python3 scripts/verify.py --changed --keep-going

# Version lockstep check
python3 scripts/check_version_sync.py

# Run each direct check or dev server from the repository root in a fresh shell.
# Backend direct checks
cd backend && uv lock --check && uv sync --frozen && uv run pytest

# Frontend direct checks
cd frontend && bun install --frozen-lockfile && bun test && bun --bun run build

# Local dev servers (host Docker stacks remain remote per AGENTS.md)
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd frontend && bun --bun run dev
```

---

## 4. Architecture & Technical Contracts

### 4.1 Viewport, Pointer & Safe-Area Rules
- **M2:** Keep the variants in [`index.css`](../../frontend/src/index.css) aligned with [`viewport.ts`](../../frontend/src/lib/viewport.ts). The router uses `mobile-shell` to choose the landing page. Without `matchMedia`, it falls back to `window.innerWidth < 768`.
  ```css
  /* Match narrow screens or short coarse-pointer screens (e.g. 956x440). */
  @custom-variant mobile-shell {
    @media (max-width: 767px), (pointer: coarse) and (max-height: 500px) {
      @slot;
    }
  }
  @custom-variant desktop-shell {
    @media (min-width: 768px) and (not ((pointer: coarse) and (max-height: 500px))) {
      @slot;
    }
  }
  ```

**M3 targets:** Use these variants for the bottom bar, rail and sidebar so a `956 × 440` landscape phone keeps the mobile shell. M2 retains the horizontal navbar.

- **Anti-Auto-Zoom Inputs (iOS WebKit):** Apply `font-size: 16px` under `@media (pointer: coarse)` globally to `input`, `select`, and `textarea` (leaving crisp `12px–14px` sizing for dense desktop tables under `@media (hover: hover) and (pointer: fine)`). Use `inputMode="decimal"` on price/quantity numeric inputs.
- **Viewport Units & Safe Areas:** Use `dvh`/`svh` instead of `vh`, and apply `env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`, `env(safe-area-inset-left)`, and `env(safe-area-inset-right)` across **both `prod` and `dev`** shells and drawers so Dynamic Island, home indicator, and landscape cutouts never clip UI.

### 4.2 Code-Based Route Tree, URL Search Params & Per-Section Memory
- [`router.tsx`](../../frontend/src/router.tsx) defines `@tanstack/react-router` routes without a Vite codegen plugin or `routeTree.gen.ts`. [`App.tsx`](../../frontend/src/App.tsx) mounts the Query, environment, sync-job and receipt providers above the router so navigation does not recreate them.
- Routes:
  - `/` and unknown paths → `/al-volo` when `mobile-shell` matches, `/workbench` otherwise (`replace: true`). The viewport rule never overrides an explicit page URL or redirects on resize.
  - `/al-volo` — instant product price, normalized unit-rate, and Deal Score lookup (`GET /api/v1/prices/summary`), lazy `PriceHistoryModal`, header-triggered `MealVoucherDrawer` adaptive sheet wrapping standalone `MealVoucherCalculator`, and quick links to `/workbench`, `/catalog/items`, and `/workflows` (M4 implemented).
  - `/workbench` — restores the draft's entry mode. Without a saved mode, start in Card Stream below `768px` wide and Grid otherwise. Both modes remain selectable; automatic `mobile-shell` switching is planned for M6.
  - `/catalog` → `/catalog/items` (`replace: true`). Items uses `q`, `cat` and the first valid `tagIds` entry. `/catalog/backlog` uses `q`, `cat` and `status` (`unassociated`, `linked`, `ignored`, `needs_attention`) without filtering the products available for linking. `/catalog/tags` and `/catalog/analytics` have their own paths. The shared validator accepts `start`, `end` and `productId`, but they do not set dates or open a drawer in M2.
  - `/accounts` and legacy `/stores` → `/accounts/expenses` (`replace: true`). Expenses uses `q` and a validated role `filter`, e.g. `/accounts/expenses?q=Market&filter=chains`. Other tabs: `/accounts/chains`, `/accounts/people`, `/accounts/assets`, `/accounts/refunds`.
  - `/workflows` — Quick Workflows (`Shared Subscriptions`).
  - `/music` (redirects `replace: true` → `/music/new`), `/music/new`, `/music/history`.
- **Startup:** Keep both landing pages in the initial bundle to avoid a second request on desktop. Load Accounts, Catalog, Workflows and Music on first visit. Music and Workflows show loading feedback without delaying a ready page (`pendingMinMs: 0`). Music owns the order draft above its two sub-tabs. In both Workbench entry modes, load the item editor only when the user chooses **New Item**; closing the list or editing the search cancels the pending opening.
- **Search:** [`useRouteSearchInput`](../../frontend/src/hooks/useRouteSearchInput.ts) updates the input immediately, then replaces the URL after `200ms` without adding a history entry per keystroke. Changing tabs, navigating Back/Forward to different filters or unmounting cancels the pending update.
- **Section memory:** The navbar restores the last `{ pathname, search }` for an inactive section. Selecting the active section returns to its [default tab](../../frontend/src/lib/sectionMemory.ts) with empty search parameters. Al Volo shortcuts go directly to their destinations. Memory lives in the root layout, not browser storage: after a reload only the current URL remains.

### 4.3 React Query Persistence & Invalidation Matrix
- **Persister:** `@tanstack/react-query-persist-client` uses a dedicated `idb-keyval` store (`createStore('firefly-companion-query-cache', 'queries')`) separate from the `draft_receipt_file` attachment. `buster: APP_VERSION` prevents restoration across versions. Without IndexedDB, queries use memory only.
- **Storage policy:** Only successful reads of categories, the full tag list and tag implications go to IndexedDB. Product results can include transaction descriptions and notes, so they stay in memory, as do account directories, balances, people and all mutations. Discard older snapshots containing any other entries before hydration, even on the same app version. The 24-hour limit applies to snapshot restoration, not automatic deletion while the app is closed.
- **[Query client defaults](../../frontend/src/lib/queryClient.tsx):** Data stays fresh for `60s`. On focus, active stale queries refetch. Inactive queries remain in memory for up to `24h` (`gcTime`), independent of the snapshot age limit (`maxAge`). Failed queries retry once except on `SessionExpiredError`. Mutations never retry automatically; the API client itself does not retry requests.
- **GET deadline:** The API client uses `AbortSignal.timeout(10_000)` when available, including for attachment reads. With a caller signal it combines both via `AbortSignal.any` where supported; otherwise it preserves caller cancellation. No automatic deadline applies to receipt uploads (up to 15 MB), full syncs or other writes.
- **[Invalidation helpers](../../frontend/src/lib/queryKeys.ts):** The table lists targets, not a network request per key. M2 observes Catalog lists and sync status, Accounts directories and the shared asset balance query (also used by Workbench and Workflows). Other reads, including price history and backlog rows, still use direct API calls. Cancel in-flight asset reads before invalidation so a first load cannot overwrite a newer balance.

| Mutation / Event | Invalidation targets (`queryKeys`, omitting `.all`) |
|---|---|
| Receipt create / push | `receipts`, `assetAccounts`, `prices.summaries`, `prices.history(id)` for each supplied product, `backlog`, `analytics.tagAnalytics` |
| Price change | `prices.summaries`, `prices.history(id)` or `prices.historyAll` without an ID, `analytics.tagAnalytics`, `backlog` |
| Catalog product change | `products`, `prices.summaries`, `tags`, `backlog` |
| Tag / implication change | `tags`, `implications`, `products`, `analytics.tagAnalytics`, `backlog` |
| Backlog change | `backlog`, `syncStatus`, `prices.summaries`, `prices.history(id)` or `prices.historyAll` without an ID, `analytics.tagAnalytics`, `refundReviews` |
| Shared subscription change | `assetAccounts`, `sharedSubscriptions` |
| Asset configuration / voucher recharge in Accounts | `assetAccounts`, `sharedSubscriptions`, `revenueAccounts` |
| Account / chain / person directory refresh | `expenseAccounts`, `companies`, `categories`, `assetAccounts`, `revenueAccounts`, `people`, `liabilityAccounts`, `refundMappings`, `backlog` |
| Refund mapping change | `liabilityAccounts`, `refundMappings` |
| Root `<FireflySyncJobsProvider>` final job update | `products`, `backlog`, `syncStatus`, `prices.summaries`, `analytics.tagAnalytics`, `syncJobs` |

### 4.4 Authelia Expired-Session Guard & Re-Authentication UX
Grounded in the live `prod` probe recorded in [#123](https://github.com/fabriziocacicia/my-firefly/issues/123#issuecomment-7955962141):
1. **[`request()`](../../frontend/src/api/client.ts):**
   - Send `Accept: application/json` by default, including on `FormData` uploads (let the browser set their `Content-Type`). In the live GET probe, Authelia returned same-origin **`401` (`text/html`)** instead of a cross-origin `302`/`303` redirect that failed CORS. Verify POST separately.
   - Check `res.status === 401` **before** calling `res.json()`. Emit a typed `SessionExpiredError` and notify a lightweight root auth-state listener.
   - Do **not** blanket-match `res.status === 403`: FastAPI legitimately returns JSON `403` with `code: "FIREFLY_READ_ONLY"` for the `[DEV]` write guard.
   - Only `fetchAttachmentBlob()` uses `redirect: 'manual'` and treats `opaqueredirect`, HTTP `3xx` or `401` as session expiry. This keeps FastAPI `307` trailing-slash redirects working for JSON requests. The in-app attachment viewer is planned for M6.
2. **[Sync jobs](../../frontend/src/hooks/useFireflySyncJobs.ts):** The root provider opens an `EventSource` while jobs are active. On error, close the stream if `readyState === 2` (`CLOSED`) and call `refreshJobs()` on every stream error. A `401` from that HTTP request triggers the banner; a closed stream alone does not.
3. **[SessionExpiredBanner](../../frontend/src/components/shell/SessionExpiredBanner.tsx):** The sticky `role="alert"` banner leaves the current page mounted. **Sign in again** is disabled during receipt submission or an attachment write.
   - Flush the [receipt draft](../../frontend/src/context/ReceiptWorkbenchContext.tsx) to `localStorage` before reloading. A storage failure blocks reload. If the stored snapshot changed in another tab, require confirmation to discard this tab's edits. A failed IndexedDB attachment write requires separate confirmation to lose that change.
   - `window.location.reload()` requests the current URL through Traefik/Authelia. Do not replay failed writes. The draft stores an assigned receipt ID immediately so a manual retry after an interrupted upload or push can reuse it instead of creating another receipt.

### 4.5 PWA Manifest, Assets, `Dockerfile` & `nginx.conf`
M2 uses a [Home Screen manifest](../../frontend/public/manifest.webmanifest), not a service worker. Installation does not provide offline access. See the [iPhone instructions](../../README.md#navigation-and-iphone-home-screen).

- **Assets under `frontend/public/`:**
  - `manifest.webmanifest` (`name: "Firefly Companion Hub"`, `short_name: "Firefly Hub"`, `start_url: "/al-volo"`, `scope: "/"`, `display: "standalone"`, `background_color: "#f8fafc"`, `theme_color: "#2563eb"`, icons referencing `/icon-192.png` and `/icon-512.png`).
  - `apple-touch-icon.png` (`180×180`) for iOS and `icon-192.png` (`192×192`), `icon-512.png` (`512×512`) for the manifest.
- **`frontend/index.html`:**
  - `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`
  - `<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />`
  - `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`
  - `<meta name="apple-mobile-web-app-capable" content="yes" />`
  - `<meta name="apple-mobile-web-app-title" content="Firefly Hub" />`
  - `<meta name="apple-mobile-web-app-status-bar-style" content="default" />`
- **[Dockerfile](../../frontend/Dockerfile):** The builder no longer copies the Tailwind v3 configs (M1). It copies `public/` before the Vite build so the manifest and PNGs reach the Nginx image (M2).
- **[Nginx](../../frontend/nginx.conf):**
  - Include MIME mapping for `.webmanifest` → `application/manifest+json`.
  - Set response headers at server scope with `always` so child locations and error pages inherit them (no `add_header` inside `location` blocks). Send `Referrer-Policy: no-referrer` to keep search terms out of referrer headers, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Content-Security-Policy` (`default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'`). `SAMEORIGIN` + `frame-ancestors 'self'` and `nosniff` align with the deployed Traefik `default-headers` middleware without duplicating or conflicting (Traefik overwrites those two via `Header.Set` and owns HTTPS `Strict-Transport-Security` / `X-XSS-Protection`, while Authelia owns headers on `302`/`401` auth responses).
  - Map status and URI to `Cache-Control`. Default to `no-cache` (including HTML, the manifest and missing assets). Use `public, max-age=31536000, immutable` only for `/assets/` responses with status 200, 206 or 304.
  - Fall back to `/index.html` for SPA deep links. Missing `/assets/` files, manifest and icons return `404`, not HTML with a success status. The `^~ /assets/` and `^~ /api/` prefixes take precedence over the image extension rule, so API attachments still reach the backend.
  - `location ^~ /api/`: send `Cache-Control: no-store` instead of any upstream cache policy, including on errors and attachment requests. Preserve `proxy_http_version 1.1; proxy_set_header Connection ""; proxy_buffering off;` for SSE streaming.
  - **HTTP compression ([#137](https://github.com/fabriziocacicia/my-firefly/issues/137)):** Intentionally omitted from the bundled Nginx config and Traefik. Live measurements on deployed `prod` (`v0.3.2`) confirmed that Cloudflare edge already compresses static JS (`682,140 B` → `171,135 B` `gzip`, `-74.9%`; `177,046 B` `zstd`, `-74.0%`) and CSS (`55,207 B` → `9,371 B` `gzip`, `-83.0%`; `9,807 B` `zstd`, `-82.2%`) with working `identity` responses and verified decoded SHA-256 integrity (`cf-cache-status: HIT`; Cloudflare omits client `Vary: Accept-Encoding` and keys encoding variants internally). Revisit `location ^~ /assets/` gzip in Nginx only if Cloudflare proxying is ever disabled.

### 4.6 Backend Price Summary Endpoint (`GET /api/v1/prices/summary`) — implemented in M4
- Added to `backend/app/api/v1/prices.py` (minimal read-only additive endpoint; **zero** DB migrations, **zero** live `firefly_client` calls).
- Reuses exact existing Python domain logic via shared `_compute_product_price_analysis` and `normalized_unit_label` (`app.services.pricing`): `receipt_refunds(session)`, `is_visible_purchase_price(refunds)`, `refund_adjusted_price(r, refunds)`, `_resolve_normalized_regular_price`, and `compute_deal_analysis(...)` (`statistics.median` baselines).
- Returns `list[ProductPriceSummary]` (each entry containing `product_id`, `record_count`, `latest_recorded_date`, `latest_paid_price`, `latest_normalized_unit_price`, `normalized_unit_label`, `analysis: DealAnalysis | null`) so `/al-volo` renders accurate prices and deal badges across all products in one local request matching `GET /api/v1/prices/history/{product_id}` exactly.
- The unit label comes from that same latest visible record (purchase date, then record ID), falling back to the catalog default when no record unit exists. A failed read is not an empty price history.

### 4.7 UX Surface Contracts
These are targets for M3–M6. M2 upgrades `PortalSelect` to Base UI `Popover` and tests nested overlays. M3 implements the Adaptive Shell (`AppShell`, `MobileMoreDrawer`), migrates `DevFireflyControl` to Base UI `Popover`, adds `Precision Light` input/safe-area styling and `visualViewport` keyboard auto-hide, and leaves the remaining modal surfaces for M4–M6.

- **Adaptive Shell & `[DEV]` Chrome:**
  - *Mobile / Landscape-touch (`mobile-shell`):* Fixed 4-tab bottom bar (`Al Volo`, `Catalogo`, `Conti`, `Altro`), `>=44px` touch targets, `padding-bottom: env(safe-area-inset-bottom)`. Automatically hidden while an input opens the software keyboard (detected via `visualViewport` checking `viewport.height * viewport.scale < window.innerHeight * 0.8` so pinch-zoom never misfires). `Altro` opens a `@base-ui/react` `Drawer` containing `Receipt Workbench`, `Abbonamenti & Workflows`, `Music Orders`, `Sync History`, and Firefly status. When `APP_ENV=dev`, a compact sticky top bar (`padding-top: env(safe-area-inset-top)`) keeps `[DEV]` and `DevFireflyControl` unmistakable.
  - *Narrow Desktop (`768–1023px`, `desktop-shell`):* `64px` fixed left Icon Rail with tooltips and bottom-pinned Firefly/`[DEV]` control (`<main>` retains `>=704px`).
  - *Wide Desktop (`>=1024px`, `desktop-shell`):* Collapsible `220px` left Sidebar (persisted preference in `localStorage`) with section labels, active badges (e.g., backlog count, active sync jobs), and bottom-pinned Firefly/`[DEV]` control using collision-aware Base UI `Popover` anchoring (replacing `absolute right-0`).
- **`/al-volo` Supermarket View:**
  - Instant search box at top (reuse `products` and `prices.summaries` from memory when available; `<50 ms` local filtering). A cold start needs a network read under the M2 storage policy.
  - Compact product rows showing brand/name, packaging badge, latest paid price, normalized unit rate (`€/kg`, `€/L`, `€/pc`), all-time low, Deal Score pill, and 1-tap `History` trigger.
  - Header **`Buoni Pasto`** opens `MealVoucherDrawer` for read-only checkout simulations. **My vouchers** locks the unit value and caps the preview at `min(8, usable_vouchers)` (per [`max_8_vouchers_per_purchase.md`](./max_8_vouchers_per_purchase.md)). A single meal-voucher account needs no selector. `GET /api/v1/firefly/asset-accounts` marks the default with `is_preferred_voucher`: most distinct synced withdrawal transactions by source account, then most recent use, alphabetical name and ID. No additional Firefly calls or changes to account ordering.
  - **Generic vouchers** accepts a custom value and optional available count (blank means unlimited owned vouchers, zero means none), while still capping per-purchase usage at `8`. It remains available without accounts or on balance errors, with a separate retry for balances. Amounts accept at most two decimal places. **Max** fits whole vouchers within the cart, availability, and the 8-voucher per-purchase cap (`min(8, available, floor(total / unitValue))`), and has a minimum 44 px touch target.
- **`PriceHistoryDrawer` & `SmartTagFilterBar`:**
  - `@base-ui/react` `Drawer` sized `100dvh`, `720–800px` wide on desktop (full-height keyboard-aware sheet via `<Drawer.VirtualKeyboardProvider>` on mobile).
  - Header includes `← Prev` / `Next →` buttons cycling through the parent view's filtered product list (prompting or pausing if an inline `SplitPriceEditor` has unsaved changes or merge checkboxes are selected).
  - Progressive row rendering (`30` rows initially + `"Show all (N)"`), automatically expanding when chart `"Show in timeline ↓"` targets an older row so refs and inline editor state stay intact.
  - `SmartTagFilterBar`: shows active tags + top 8 root/most-used tags + `+ Filter Tags (285)` button opening a virtualized (`@tanstack/react-virtual`) Base UI `Combobox`/`Drawer` with hierarchy hints.
- **`Receipt Workbench`, Attachment Viewer & `@container` Tables:**
  - `WorkbenchHeader` collapses metadata into a compact 1-line summary bar (expanding on click or if required fields are missing).
  - `ReceiptAttachmentViewer`: replaces `<a target="_blank">` links with an in-app overlay (`Close` + `Share` + `Download`). Pre-fetches the attachment `Blob` on open using `redirect: 'manual'` (so `navigator.share({ files })` retains iOS Safari user activation and never traps standalone PWA users without a Back button). On desktop `>=1280px`, offers a toggle to pin the receipt preview side-by-side to the right of the line items.
  - On `mobile-shell`, `Receipt Workbench` automatically renders the existing `CardStreamView` (no duplicate fallback card view inside `TabularGridView`).
  - `ExpenseAccountsTab`, `CatalogAnalyticsTab`, and `FireflyBacklogTab` use Tailwind v4 `@container` breakpoints so filter bars and tables adapt cleanly to the actual `<main>` container width at `768–900px`.

---

## 5. Project Structure (Key Additions & Touches)

M1–M4:

```text
backend/app/api/v1/prices.py                          # M4: GET /api/v1/prices/summary
backend/tests/test_price_summary.py                   # M4: parity with /prices/history/{id} & zero Firefly HTTP
docs/decisions/
  ADR-003-frontend-ui-stack-and-pwa-architecture.md   # Accepted stack & PWA ADR
docs/designs/
  mobile_and_desktop_ux_rethink.md                    # This specification
frontend/
  public/                                             # manifest.webmanifest + PNG icons
  index.html                                          # viewport-fit=cover, min-h-dvh, manifest & Apple meta
  nginx.conf                                          # MIME, CSP/security headers, immutable /assets/, no-cache, SSE HTTP/1.1
  Dockerfile                                          # Drop v3 configs (m1), COPY public ./public (m2)
  src/
    App.tsx                                           # Root provider composition
    index.css                                         # Tailwind v4 @import, @custom-variant, coarse 16px inputs & tabular-nums
    router.tsx                                        # @tanstack/react-router code-based tree wired into AppShell
    hooks/useRouteSearchInput.ts                      # Cancellable URL search debounce
    lib/
      alVoloUtils.ts                                  # M4: search normalization, ranking & unit-rate formatting
      queryClient.tsx                                 # Query clients, provider and metadata persister
      queryKeys.ts                                    # Keys and invalidation helpers
      sectionMemory.ts                                # Navigation defaults and restore/reset rules
      viewport.ts                                     # mobile-shell / desktop-shell / wide-desktop & virtualViewport helpers
    api/client.ts                                     # Accept: application/json, 401 SessionExpiredError, GET timeout
    context/
      DevEnvironmentContext.tsx                       # Single root [DEV] provider
      FireflySyncJobsContext.tsx                      # Single root SSE sync provider + cache invalidation
      ReceiptWorkbenchContext.tsx                     # Shared balances and local draft recovery
    components/
      DevFireflyControl.tsx                           # Base UI Popover with compact/side/align props (m3)
      workflows/MealVoucherCalculator.tsx             # M4: pure split math + read-only checkout calculator
      workflows/MealVoucherDrawer.tsx                 # M4: Base UI adaptive calculator sheet with keyboard provider
      shell/AppShell.tsx                              # Adaptive navigation shell (m3)
      shell/MobileMoreDrawer.tsx                      # Base UI Drawer for secondary mobile destinations (m3)
      shell/SessionExpiredBanner.tsx                  # Re-authentication prompt with safe-area padding
      common/PortalSelect.tsx                         # Base UI Popover
    pages/AlVoloPage.tsx                              # M4: instant price check, Deals only & MealVoucherDrawer
    test/testUtils.tsx                                # Viewport + visualViewport mock and virtualizer geometry
```

Planned additions:

```text
frontend/src/components/
  common/SmartTagFilterBar.tsx                        # M5: virtualized tag picker
  catalog/PriceHistoryDrawer.tsx                      # M5: full-height drawer and progressive rows
  common/ReceiptAttachmentViewer.tsx                  # M6: in-app Blob preview, share and pin
```

---

## 6. Code Style

### Authelia `401` Guard (M2)
Use [`request<T>(endpoint, options)`](../../frontend/src/api/client.ts) for JSON endpoints and `FormData` uploads. Pass the caller's `signal` through `options`; `buildRequestSignal(method, options?.signal)` applies the GET-only deadline. Keep status handling in the client so the banner and Query retry policy see the same `SessionExpiredError`.

### Read-Only Price Summary (`backend/app/api/v1/prices.py`, M4 sketch)
```python
@router.get("/summary", response_model=list[ProductPriceSummary])
def get_product_price_summaries(session: Session = Depends(get_session)):
    refunds = receipt_refunds(session)
    # Group visible PriceRecord rows in Python, apply refund_adjusted_price(r, refunds),
    # and reuse compute_deal_analysis(...) so numbers match /prices/history/{id} identically.
```

---

## 7. Testing Strategy

### M2 automated checks (`cd frontend && bun test`)

- [`happydom.ts`](../../frontend/happydom.ts) disables Base UI animations and supplies `ResizeObserver` if absent. [`testUtils.tsx`](../../frontend/src/test/testUtils.tsx) supplies `mockViewport()` and virtualizer geometry. Use `createMemoryHistory` and a fresh `createTestQueryClient()` (no retries or focus refetch, `gcTime: Infinity`). `App` disables persistence by default on `about:` URLs.
- [Base UI spike](../../frontend/src/components/common/PortalSelect.baseui.test.tsx): backdrop drag, `pointercancel`, busy dismissal lock, nested `PortalSelect` Escape before `Dialog`/`Drawer`, and a 300-item virtual list with `initialRect`.
- [Router integration](../../frontend/src/router.test.tsx): portrait, landscape-touch and desktop landings, deep links, section restore/reset, pending searches, Music drafts, on-demand editor cancellation, balance refresh and receipt recovery after expiry.
- [Query persistence](../../frontend/src/lib/queryClient.test.ts): allowlisted metadata only, rejection of mixed snapshots without clearing attachments, retry policy and sync invalidations.
- [API client](../../frontend/src/api/client.test.tsx): JSON `Accept` on uploads, `401` before parsing, ordinary DEV `403`, GET deadlines and cancellation, Blob redirects and the HTTP check after an SSE error.
- [PWA assets](../../frontend/src/pwaAssets.test.ts): manifest, PNG sizes, HTML metadata, Docker build inputs and Nginx configuration. These checks do not exercise a deployed proxy or iOS installation.

### M2 live checks (remote deployment, still to verify)

1. On the physical iPhone, install from `prod` over HTTPS behind Traefik and Authelia. Check the icon and standalone launch at `/al-volo` in portrait and landscape.
2. Background the app with a test receipt draft and attachment. After session expiry, check that a request triggers the banner. Before signing in, confirm that an empty `POST /api/v1/music-orders/parse` with `Accept: application/json` receives `401`, not a cross-origin redirect. The [parser](../../backend/app/api/v1/music_orders.py) requires a store ID and does not create an order. Sign in and verify the current URL, draft and attachment.
3. With an active sync job, check that `/api/v1/firefly-sync/jobs/stream` delivers updates through Traefik without buffering. Verify that an error followed by an HTTP `401` shows the banner.

### Later modules

- **M3–M6 frontend:** Check `440×956`, `956×440` landscape-touch, `768–900px` and `1440px+`. Verify keyboard auto-hide, tag picker virtualization and drawer navigation. On iPhone also check safe areas, input zoom, the drawer keyboard and attachment preview/share with a way back.
- **M4 backend (`cd backend && uv run pytest`):** In `test_price_summary.py`, compare `/prices/summary` with `/prices/history/{id}` for standard products, loose weights, merged voucher splits, redirected full returns, confirmed net vs checkout partial refunds and products without prices. Assert zero outbound HTTP calls.

---

## 8. Boundaries

- **Always:**
  - Segregate concerns cleanly per module (`build(frontend)` PR separate from `feat(...)` PRs).
  - Update `CHANGELOG.md` under `## [Unreleased]` (one short user-facing sentence) on every `feat`/`fix` PR; do **not** edit `CHANGELOG.md` on `build`/`docs` PRs.
  - Run full `python3 scripts/verify.py` before committing or opening each PR.
  - Use `Part of #123` on intermediate PRs; close `#123` only on the final V1 slice.
  - Keep `AGENTS.md`, `README.md`, and `docs/designs/SITEMAP.md` in sync whenever scripts, modal hooks, or navigation change.
- **Ask first:**
  - Falling back from Vite 8 to Vite 7 (if Alpine `musl` issues arise) or adding any dependency outside `ADR-003`.
  - Any backend schema/migration change (none planned for V1).
  - Running live Docker commands (never run locally — provide host commands for the user).
- **Never:**
  - Manually edit SemVer numbers in `backend/pyproject.toml`, `backend/uv.lock`, or `frontend/package.json` (`ADR-002`).
  - Commit directly to `main`, or commit local scratchpads (`tasks/`, `docs/intent/`).
  - Add a Workbox Service Worker in V1 or blanket-treat HTTP `403` as Authelia session expiry.
  - Store personal balances, real domains, or LAN IPs in repository docs or tests.

---

## 9. Success Criteria

- [x] `m1`: `React 19.2.x`, `Tailwind CSS 4.x` (`@tailwindcss/vite`) and `Vite 8.x` passed `python3 scripts/verify.py` and CI `linux/arm64` `docker-build` in [#135](https://github.com/fabriziocacicia/my-firefly/pull/135).
- [x] `m2`: Visiting `/` redirects (`replace: true`) to `/al-volo` on mobile/landscape-touch and `/workbench` on desktop without overriding explicit page URLs or resize events. The navbar restores the last tab and URL filters until reload and resets the active section on re-selection.
- [ ] `m2`: Verify standalone installation, SSE delivery and Authelia on the deployed stack. An HTTP `401` (including from `refreshJobs()` after an SSE error) shows the banner. Verify that re-login restores the saved receipt and attachment without replaying writes.
- [x] `m3`: All destinations are reachable on mobile and desktop. `AppShell.test.tsx` and `viewport.test.ts` check navigation choices, shell selection and keyboard visibility. Check for horizontal nav scrolling or clipping at `440px`, `768px`, `900px`, `956px` and `1440px` in a browser, not happy-dom.
- [x] `m3.1` (after M4): At `1024px` the Workbench price input measured `88px` (minimum `80px`) with the sidebar expanded or collapsed, without horizontal grid scrolling. At `640×240` Altro scrolled internally with Close reachable. Closing Sync History restored focus to Altro, and switching to desktop and back left both drawers closed. Al Volo search and the voucher sheet passed on the same local build with mocked APIs.
- [ ] `m3`: Verify on physical iPhone 16 Pro Max (portrait `440×956` and landscape `956×440`): zero iOS WebKit input auto-zoom, Dynamic Island & home-bar safe areas in both `prod` and `dev`, software keyboard auto-hide, and `[DEV]` chrome visibility.
- [x] `m4`: `GET /api/v1/prices/summary` matches `/api/v1/prices/history/{id}` across refund/merge/loose-weight cases with zero Firefly HTTP calls (verified in `test_price_summary.py`); `/al-volo` renders instant local search, Deal Scores, lazy `PriceHistoryModal`, and header-triggered `MealVoucherDrawer` wrapping `MealVoucherCalculator` (verified in `AlVoloPage.test.tsx`; live iPhone timing check pending).
- [ ] `m5`: `Tag Analytics` and `Catalog` no longer render an uncollapsed `285+` tag-pill wall; `PriceHistoryDrawer` uses `100dvh` (`720–800px` desktop) with working `← / →` navigation and progressive rows preserving inline `SplitPriceEditor` state and `"Show in timeline ↓"`.
- [ ] `m6`: `Receipt Workbench` shows a compact collapsible header, auto-switches to `CardStreamView` on mobile-shell, previews/shares attachments in-app without trapping standalone iOS PWA users, and `ExpenseAccountsTab` keeps a full-width usable search input at `768–900px`.

---

## 10. Out of Scope (Deferred)

- **Universal Search & Quick-Action Omnibox (`⌘K`, `V2`)** — Tracked in [#129](https://github.com/fabriziocacicia/my-firefly/issues/129).
- **Mobile-to-Desktop Quick Snap Server-Side Receipt Photo Drafts (`V5`)** — Tracked in [#130](https://github.com/fabriziocacicia/my-firefly/issues/130).
- **OLED Dark Mode & Adaptive Color Tokens (`V6b`)** — Tracked in [#131](https://github.com/fabriziocacicia/my-firefly/issues/131).
- **Desktop Fixed 2-Column Master-Detail Split Pane** — Rejected (crushes tables at `1280–1440px` and risks losing inline edits).
- **Workbox Service Worker (`vite-plugin-pwa`) in V1** — Deferred per `ADR-003` (avoid Authelia/attachment/lockstep hazards).
- **Desktop power-keyboard mass-entry shortcuts & external framework rewrite** — Excluded per confirmed intent.

---

## 11. Open Questions

No open architecture decisions (see [`ADR-003`](../decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md) and [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)). Section 7 separates M2 live verification from later UI acceptance checks.

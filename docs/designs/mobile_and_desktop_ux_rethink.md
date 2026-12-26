# Spec: Mobile ("Supermarket Mode") & Desktop UX Rethink — V1

- **Issue:** [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)
- **Idea One-Pager:** [`docs/ideas/issue-123-ux-and-ui-stack-rethink.md`](../ideas/issue-123-ux-and-ui-stack-rethink.md)
- **Architecture Decision Record:** [`docs/decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md`](../decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md)
- **Draft PR (Docs):** [#132](https://github.com/fabriziocacicia/my-firefly/pull/132)
- **Deferred Backlog Issues:** [#129](https://github.com/fabriziocacicia/my-firefly/issues/129) (`Omnibox ⌘K`), [#130](https://github.com/fabriziocacicia/my-firefly/issues/130) (`Quick Snap Draft`), [#131](https://github.com/fabriziocacicia/my-firefly/issues/131) (`OLED Dark Mode`)
- **Status:** Proposed

---

## 1. Objective & Scope

### Problem & Measured Baseline (Real Dataset Scale)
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
| `m4-supermarket-al-volo` | `feat(ux): add mobile Al Volo price check and shared meal-voucher helper` | Read-only backend `GET /api/v1/prices/summary` reusing Python refund/median logic; extract shared `<MealVoucherSplitterCard>` from `WorkflowsPage`; build `/al-volo` instant cached price/deal search with 1-tap `+ Log Price` drawer and compact voucher balance/split card. | `m3-adaptive-shell-ergonomics` |
| `m5-catalog-drawers-tag-picker` | `feat(catalog): add wide PriceHistory drawer and virtualized Smart Tag Filter` | Convert `PriceHistoryModal` to full-height `100dvh` (`720–800px` desktop) Base UI Drawer with `← / →` navigation and progressive rows (`30` initial + `"Show all"`); replace `285+` tag-pill walls in `CatalogPage` and `CatalogAnalyticsTab` with virtualized `SmartTagFilterBar`; add `@container` rules to Catalog/Analytics/Backlog. | `m3-adaptive-shell-ergonomics`, `m4-supermarket-al-volo` |
| `m6-workbench-accounts-polish` | `feat(workbench): compact Workbench header, in-app attachment viewer, and remaining polish` | Collapsible 1-line summary `WorkbenchHeader`; in-app `ReceiptAttachmentViewer` (pre-fetched Blob for Share/Close on iOS PWA + side-by-side desktop pane `>=1280px`); automatic `CardStreamView` on mobile-shell; `@container` fixes for `ExpenseAccountsTab` (`768–900px` search/filter bar), `MusicOrdersPage`; migrate remaining modals cleanly to Base UI; final `README.md` / `CHANGELOG.md` sync. | `m3-adaptive-shell-ergonomics`, `m5-catalog-drawers-tag-picker` |

**Build order:** `m1-toolchain-upgrade` → `m2-foundation-pwa-auth` → `m3-adaptive-shell-ergonomics` → `m4-supermarket-al-volo` → `m5-catalog-drawers-tag-picker` → `m6-workbench-accounts-polish`.

---

## 3. Tech Stack & Commands

### Target Frontend Stack (`ADR-003`)
- **Core:** `react@^19.2`, `react-dom@^19.2`, `typescript@^5.9`, `lucide-react` (React 19 compatible release), `clsx`, `idb-keyval@^6.2.1`
- **Build & CSS:** `vite@^8` (fallback `vite@^7`), `@vitejs/plugin-react`, `tailwindcss@^4`, `@tailwindcss/vite`
- **UI Primitives:** `@base-ui/react@^1` (`Dialog`, `Drawer`, `Combobox`, `Select`, `Popover`, `Tabs`)
- **Routing, State & Virtualization:** `@tanstack/react-router`, `@tanstack/react-query@^5`, `@tanstack/react-query-persist-client@^5`, `@tanstack/query-async-storage-persister@^5`, `@tanstack/react-virtual@^3`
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
- **Canonical `mobile-shell` condition (single source of truth shared by CSS and JS):**
  ```css
  /* Match portrait phones (<768px) AND landscape phones such as iPhone 16 Pro Max (956x440) */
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
  - Ensures `956 × 440` landscape iPhone 16 Pro Max **never** activates desktop sidebar/rail or `14px` inputs over the mobile shell.
- **Anti-Auto-Zoom Inputs (iOS WebKit):** Apply `font-size: 16px` under `@media (pointer: coarse)` globally to `input`, `select`, and `textarea` (leaving crisp `12px–14px` sizing for dense desktop tables under `@media (hover: hover) and (pointer: fine)`). Use `inputMode="decimal"` on price/quantity numeric inputs.
- **Viewport Units & Safe Areas:** Use `dvh`/`svh` instead of `vh`, and apply `env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`, `env(safe-area-inset-left)`, and `env(safe-area-inset-right)` across **both `prod` and `dev`** shells and drawers so Dynamic Island, home indicator, and landscape cutouts never clip UI.

### 4.2 Code-Based Route Tree, URL Search Params & Per-Section Memory
- Implemented via `@tanstack/react-router` **code-based** routes (`frontend/src/router.tsx`) — zero Vite codegen plugin, zero `routeTree.gen.ts`.
- Routes:
  - `/` → client-side redirect (`replace: true`) on initial entry only: `/al-volo` when `mobile-shell` matches (aligned with PWA `start_url: "/al-volo"`), `/workbench` otherwise. Direct navigation to explicit URLs and subsequent viewport resizes **never** trigger a redirect.
  - `/al-volo` — Supermarket Quick Hub (price search + compact meal-voucher helper).
  - `/workbench` — Receipt Workbench (reuses `CardStreamView` automatically when `mobile-shell` matches).
  - `/catalog` (redirects `replace: true` → `/catalog/items`), `/catalog/items`, `/catalog/backlog`, `/catalog/tags`, `/catalog/analytics` (typed `validateSearch` for `q`, `tagIds`, `cat`, `status`, `start`, `end`, `productId` drawer param).
  - `/accounts` (redirects `replace: true` → `/accounts/expenses`), `/accounts/expenses`, `/accounts/chains`, `/accounts/people`, `/accounts/assets`, `/accounts/refunds` (legacy `'stores'` alias maps to `/accounts/expenses`).
  - `/workflows` — Full Quick Workflows (`Shared Subscriptions` + `Meal Voucher Splitter`).
  - `/music` (redirects `replace: true` → `/music/new`), `/music/new`, `/music/history`.
  - Unknown paths fall back cleanly to `/al-volo` (mobile-shell) or `/workbench` (desktop) with `replace: true`.
- **Startup:** Keep both landing pages in the initial bundle to avoid a second request on desktop. Load Accounts, Catalog, Workflows and Music on first visit. Music owns the order draft above its two sub-tabs. In both Workbench entry modes, load the item editor only when the user chooses **New Item**; closing the list or editing the search cancels the pending opening.
- **Search Input Debouncing:** Local controlled input state drives typing immediately; URL `navigate({ search, replace: true })` is debounced (`200ms`) and **cancelled** on route transition/unmount so a pending timer never clobbers the destination route or floods browser Back history.
- **Per-Section Last-Location Memory:** The shell records the last visited `{ pathname, search }` per top-level section. Clicking an inactive section restores its last location; clicking the **currently active** section resets it to the section root.

### 4.3 React Query Persistence & Invalidation Matrix
- **Persister:** `@tanstack/react-query-persist-client` + `idb-keyval` using a **dedicated store** (`createStore('firefly-companion-query-cache', 'queries')`), completely isolated from `ReceiptWorkbenchContext`'s `'draft_receipt_file'`. Guarded cleanly when `typeof indexedDB === 'undefined'` (such as `happy-dom` tests). `buster` includes `APP_VERSION`.
- **Storage policy:** Only successful reads of categories, the full tag list and tag implications go to IndexedDB. Product results can include transaction descriptions and notes, so they stay in memory, as do account directories, balances, people and all mutations. Discard older snapshots containing any other entries before hydration, even on the same app version. The 24-hour limit applies to snapshot restoration, not automatic deletion while the app is closed.
- **QueryClient Defaults:**
  - `staleTime: 60_000`, `gcTime: 1000 * 60 * 60 * 24` (24h persisted reads).
  - `refetchOnWindowFocus: true` **only when stale** (so returning to the iOS PWA refreshes stale store data without unnecessary bursts on fresh cache).
  - `retry: 1` for read-only GETs; **`retry: 0` for all mutations** (preventing duplicate Firefly III transactions on weak cellular timeouts).
  - Read-only GET timeout (`10_000ms`) composed with React Query's `signal` via `AbortSignal.any`; **never** applied to `FormData` receipt uploads (up to 15 MB HEIC), `POST /firefly-sync/transactions?mode=full`, or non-idempotent write mutations.
  - Export `createTestQueryClient()` (`retry: false`, no persister) for `bun test`.
- **Centralized `queryKeys.ts` & Invalidation Matrix:**

| Mutation / Event | Invalidated Query Keys |
|---|---|
| Receipt create / push (`pushToFirefly`) | `receipts`, `assetAccounts`, `priceSummaries`, `priceHistory(productIds)`, `backlog`, `tagAnalytics` |
| Price record / patch / delete / merge / unmerge | `priceSummaries`, `priceHistory(productId)`, `tagAnalytics`, `backlog` |
| Product create / update / delete / propagate | `products`, `priceSummaries`, `tags`, `backlog` |
| Tag / implication create / update / delete | `tags`, `implications`, `products`, `tagAnalytics`, `backlog` |
| Backlog link / unlink / ignore / refund review | `backlog`, `priceSummaries`, `priceHistory(productId)`, `tagAnalytics`, `refundReviews` |
| Asset config / voucher recharge / voucher split | `assetAccounts`, `sharedSubscriptions` |
| Shared subscription execute / config / override | `assetAccounts`, `sharedSubscriptions` |
| Account / chain / person / refund-mapping mutation | `expenseAccounts`, `companies`, `categories`, `people`, `liabilityAccounts`, `refundMappings`, `backlog` |
| Root `<FireflySyncJobsProvider>` SSE job completion | `products`, `backlog`, `priceSummaries`, `tagAnalytics`, `syncJobs` |

### 4.4 Authelia Expired-Session Guard & Re-Authentication UX
Grounded in the live `prod` probe recorded in [#123](https://github.com/fabriziocacicia/my-firefly/issues/123#issuecomment-7955962141):
1. **`frontend/src/api/client.ts` (`request()`):**
   - Always send `Accept: application/json` by default (including `FormData` uploads — only omit `Content-Type` for `FormData`). With `Accept: application/json`, Authelia answers expired sessions with same-origin **`401` (`text/html`)** instead of cross-origin `302`/`303` redirects that fail CORS (`TypeError: Load failed`).
   - Check `res.status === 401` **before** calling `res.json()`. Emit a typed `SessionExpiredError` and notify a lightweight root auth-state listener.
   - Do **not** blanket-match `res.status === 403`: FastAPI legitimately returns JSON `403` with `code: "FIREFLY_READ_ONLY"` for the `[DEV]` write guard.
   - Reserve `redirect: 'manual'` (treating `res.type === 'opaqueredirect'` as `SessionExpiredError`) strictly for non-JSON `fetch` calls (e.g., Blob attachment viewer fetches) so FastAPI `307` trailing-slash redirects on JSON endpoints continue working normally.
2. **`useFireflySyncJobs.ts` (hoisted to `<FireflySyncJobsProvider>`):**
   - On `EventSource` `onerror`, close the stream cleanly when `readyState === EventSource.CLOSED` (`2`); let `refreshJobs()` hit `401` and trigger the shared expired-session flow.
3. **`<SessionExpiredBanner>` (non-destructive UI):**
   - Displays a prominent top banner/modal overlay: *"Your session has expired — sign in again to continue. Local receipt drafts and attachments are preserved."*
   - Clicking **Sign in again** runs `window.location.reload()`, letting Traefik/Authelia perform the standard login redirect and return directly to the current URL with `localStorage` and IndexedDB drafts intact.
4. **Implementation Verification Note:** Confirm on `prod` during `m2` that `POST` with `Accept: application/json` also returns `401` from Authelia (matching the verified `GET` behavior).

### 4.5 PWA Manifest, Assets, `Dockerfile` & `nginx.conf`
- **Assets under `frontend/public/`:**
  - `manifest.webmanifest` (`name: "Firefly Companion Hub"`, `short_name: "Firefly Hub"`, `start_url: "/al-volo"`, `scope: "/"`, `display: "standalone"`, `background_color: "#f8fafc"`, `theme_color: "#2563eb"`, icons referencing `/icon-192.png` and `/icon-512.png`).
  - `apple-touch-icon.png` (`180×180`), `icon-192.png` (`192×192`), `icon-512.png` (`512×512`) — raster PNGs required by iOS.
- **`frontend/index.html`:**
  - `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`
  - `<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />`
  - `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`
  - `<meta name="apple-mobile-web-app-capable" content="yes" />`
  - `<meta name="apple-mobile-web-app-title" content="Firefly Hub" />`
  - `<meta name="apple-mobile-web-app-status-bar-style" content="default" />`
- **`frontend/Dockerfile`:**
  - In `m1`: drop `postcss.config.js` and `tailwind.config.js` from `COPY` once Tailwind CSS 4 uses `@tailwindcss/vite`.
  - In `m2`: add `COPY public ./public` to the builder stage so PNG icons and `manifest.webmanifest` ship inside the GHCR `linux/arm64` image.
- **`frontend/nginx.conf`:**
  - Include MIME mapping for `.webmanifest` → `application/manifest+json`.
  - Set response headers at server scope with `always` so child locations and error pages inherit them. Send `Referrer-Policy: no-referrer` to keep search terms out of referrer headers.
  - Map status and URI to `Cache-Control`. Default to `no-cache` (including HTML, the manifest and missing assets). Use `public, max-age=31536000, immutable` only for `/assets/` responses with status 200, 206 or 304.
  - `location ~* \.(png|svg|ico)$`: `try_files $uri =404;`.
  - `location ^~ /api/`: send `Cache-Control: no-store` instead of any upstream cache policy, including on errors and attachment requests. Preserve `proxy_http_version 1.1; proxy_set_header Connection ""; proxy_buffering off;` for SSE streaming.

### 4.6 Backend Price Summary Endpoint (`GET /api/v1/prices/summary`)
- Added to `backend/app/api/v1/prices.py` (minimal read-only additive endpoint; **zero** DB migrations, **zero** live `firefly_client` calls).
- Reuses exact existing Python domain logic: `receipt_refunds(session)`, `is_visible_purchase_price(refunds)`, `refund_adjusted_price(r, refunds)`, `_resolve_normalized_regular_price`, and `compute_deal_analysis(...)` (`statistics.median` baselines).
- Returns `list[ProductPriceSummary]` (each entry containing `product_id`, `record_count`, `latest_recorded_date`, `latest_paid_price`, `latest_normalized_unit_price`, `normalized_unit_label`, `analysis: DealAnalysis | null`) so `/al-volo` renders accurate prices and deal badges across all products in one local request matching `GET /api/v1/prices/history/{product_id}` exactly.

### 4.7 UX Surface Contracts
- **Adaptive Shell & `[DEV]` Chrome:**
  - *Mobile / Landscape-touch (`mobile-shell`):* Fixed 4-tab bottom bar (`Al Volo`, `Catalogo`, `Conti`, `Altro`), `>=44px` touch targets, `padding-bottom: env(safe-area-inset-bottom)`. Automatically hidden while an input opens the software keyboard (detected via `visualViewport` checking `viewport.height * viewport.scale < window.innerHeight * 0.8` so pinch-zoom never misfires). `Altro` opens a `@base-ui/react` `Drawer` containing `Receipt Workbench`, `Abbonamenti & Workflows`, `Music Orders`, `Sync History`, and Firefly status. When `APP_ENV=dev`, a compact sticky top bar (`padding-top: env(safe-area-inset-top)`) keeps `[DEV]` and `DevFireflyControl` unmistakable.
  - *Narrow Desktop (`768–1023px`, `desktop-shell`):* `64px` fixed left Icon Rail with tooltips and bottom-pinned Firefly/`[DEV]` control (`<main>` retains `>=704px`).
  - *Wide Desktop (`>=1024px`, `desktop-shell`):* Collapsible `220px` left Sidebar (persisted preference in `localStorage`) with section labels, active badges (e.g., backlog count, active sync jobs), and bottom-pinned Firefly/`[DEV]` control using collision-aware Base UI `Popover` anchoring (replacing `absolute right-0`).
- **`/al-volo` Supermarket View:**
  - Instant search box at top (reads cached `products` + `priceSummaries` immediately on mount; `<50 ms` local filtering).
  - Compact product rows showing brand/name, packaging badge, latest paid price, normalized unit rate (`€/kg`, `€/L`, `€/pc`), all-time low, Deal Score pill, and 1-tap `+ Log Price` & `History` triggers.
  - Below the list when search is empty (or compact header toggle): shared `<MealVoucherSplitterCard>` showing available usable vouchers and quick split math (`Vouchers × €unit + Card remainder`), **without** monthly Spotify/iCloud+ cards.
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

```text
docs/decisions/
  ADR-003-frontend-ui-stack-and-pwa-architecture.md   # Accepted stack & PWA ADR
docs/designs/
  mobile_and_desktop_ux_rethink.md                    # This specification
backend/app/api/v1/prices.py                          # Additive GET /api/v1/prices/summary
backend/tests/test_price_summary.py                   # Parity tests vs /prices/history/{id}
frontend/
  public/                                             # manifest.webmanifest + PNG icons
  index.html                                          # viewport-fit=cover, manifest & Apple meta
  nginx.conf                                          # MIME, immutable /assets/, no-cache, SSE HTTP/1.1
  Dockerfile                                          # Drop v3 configs (m1), COPY public ./public (m2)
  src/
    index.css                                         # Tailwind v4 @import, @theme, @custom-variant
    router.tsx                                        # @tanstack/react-router code-based tree
    lib/
      queryClient.ts                                  # QueryClient, idb-keyval persister, queryKeys.ts
      viewport.ts                                     # mobile-shell / desktop-shell matchMedia helpers
    api/client.ts                                     # Accept: application/json, 401 SessionExpiredError, GET timeout
    context/
      DevEnvironmentContext.tsx                       # Single root [DEV] provider
      FireflySyncJobsContext.tsx                      # Single root SSE sync provider + cache invalidation
    components/
      shell/
        AppShell.tsx                                  # Adaptive Sidebar / Icon Rail / Bottom Bar shell
        MobileMoreDrawer.tsx                          # Base UI Drawer for Workbench, Workflows, Music, Sync
        SessionExpiredBanner.tsx                      # Non-destructive Authelia re-auth prompt
      common/
        PortalSelect.tsx                              # Upgraded internals on @base-ui/react
        SmartTagFilterBar.tsx                         # Compact chips + virtualized 285+ tag picker
        ReceiptAttachmentViewer.tsx                   # In-app Blob preview/share/pin viewer
      catalog/
        PriceHistoryDrawer.tsx                        # 100dvh Base UI Drawer with <- / -> & progressive rows
      workflows/
        MealVoucherSplitterCard.tsx                   # Shared card reused by /al-volo & /workflows
    pages/
      AlVoloPage.tsx                                  # Mobile supermarket landing (prices + vouchers)
```

---

## 6. Code Style

### Authelia `401` Guard (`frontend/src/api/client.ts`)
```typescript
const defaultHeaders: Record<string, string> = {
  Accept: 'application/json',
  ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
};

const res = await fetch(`${BASE_URL}${endpoint}`, {
  ...options,
  headers: { ...defaultHeaders, ...(options?.headers as Record<string, string> | undefined) },
  signal: combinedSignal, // GET reads only; never applied to uploads or write mutations
});

if (res.status === 401) {
  notifySessionExpired();
  throw new SessionExpiredError('Session expired. Please sign in again.');
}
// JSON 403 responses (e.g., DEV FIREFLY_READ_ONLY) flow through normal error parsing.
```

### Read-Only Price Summary (`backend/app/api/v1/prices.py`)
```python
@router.get("/summary", response_model=list[ProductPriceSummary])
def get_product_price_summaries(session: Session = Depends(get_session)):
    refunds = receipt_refunds(session)
    # Group visible PriceRecord rows in Python, apply refund_adjusted_price(r, refunds),
    # and reuse compute_deal_analysis(...) so numbers match /prices/history/{id} identically.
```

---

## 7. Testing Strategy

- **Backend (`cd backend && uv run pytest`):**
  - `test_price_summary.py`: verify `GET /api/v1/prices/summary` matches `GET /api/v1/prices/history/{id}` across standard products, loose-weight items, merged voucher splits, redirected full returns, confirmed net vs checkout partial refunds, and products with zero prices — asserting zero outbound HTTP calls.
- **Frontend (`cd frontend && bun test`):**
  - Shared test helpers: `ResizeObserver` polyfill & `matchMedia` mock helper in `happydom.ts` / `testing-library.ts`, `createMemoryHistory` router wrapper, and per-render `createTestQueryClient()` (`retry: false`, no IndexedDB persister).
  - Verify Base UI invariants: drag-on-backdrop/release-inside does not close, `pointercancel` cancels dismiss, nested `Escape` closes inner `Combobox`/`Select` before parent `Dialog`/`Drawer`, and `disabled` busy flag blocks dismissal.
  - Verify `client.ts`: sends `Accept: application/json` (including `FormData`), throws `SessionExpiredError` on `401` `text/html` without calling `res.json()`, preserves JSON `403` `FIREFLY_READ_ONLY`, handles `opaqueredirect` on non-JSON Blob fetches, and closes `EventSource` on `readyState === 2`.
  - Verify responsive branches (`440×956` portrait, `956×440` landscape-touch, `768–900px`, `1440px+`): `/` `replace: true` redirect behavior, per-section memory restore/reset, keyboard auto-hide threshold, `SmartTagFilterBar` virtualization (`initialRect`), and `PriceHistoryDrawer` `← / →` navigation.
- **Live Remote Handoff Verification (iPhone 16 Pro Max + Desktop, since Docker runs remotely):**
  - Install `prod` PWA over Traefik HTTPS + Authelia; confirm full-screen standalone launch onto `/al-volo`, icon/safe-area cutouts in portrait & landscape, zero input auto-zoom, virtual keyboard behavior inside `Drawer`, and receipt attachment preview/share without getting trapped.
  - Run expired-session check on iPhone PWA (background with receipt draft + attachment, expire Authelia cookie, reopen, verify re-auth prompt preserves draft and attachment).
  - Verify `POST` + `Accept: application/json` returns `401` on `prod` Authelia.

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

- [ ] `m1`: `React 19.2.x`, `Tailwind CSS 4.x` (`@tailwindcss/vite`), and `Vite 8.x` (or `7.x` fallback) pass `python3 scripts/verify.py` and CI `linux/arm64` `docker-build`.
- [ ] `m2–m3`: Zero horizontal nav scrolling or clipping at `440px`, `768px`, `900px`, `956px`, and `1440px`; 100% of app features accessible on both mobile and desktop.
- [ ] `m3`: Zero iOS WebKit input auto-zoom on iPhone 16 Pro Max in both portrait (`440×956`) and landscape (`956×440`); all mobile touch targets `>=44px`; full Dynamic Island & home-bar safe areas in both `prod` and `dev`; `[DEV]` chrome remains prominent on all shells.
- [ ] `m2`: Expired Authelia session surfaces `<SessionExpiredBanner>` on both JSON fetches and SSE `CLOSED`, and re-login preserves `localStorage` and IndexedDB drafts/attachments.
- [ ] `m2`: Visiting `/` redirects (`replace: true`) to `/al-volo` on mobile/landscape-touch and `/workbench` on desktop without overriding explicit URLs or resize events; switching top-level sections preserves last sub-tab and filters.
- [ ] `m4`: `/al-volo` renders cached product prices & Deal Scores in `<50 ms` on repeat/cold loads; `GET /api/v1/prices/summary` matches `/api/v1/prices/history/{id}` across refund/merge/loose-weight cases with zero Firefly HTTP calls.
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

None — all Phase 3 open questions are resolved (see [`ADR-003`](../decisions/ADR-003-frontend-ui-stack-and-pwa-architecture.md) and [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)). One minor runtime verification (confirming `POST` + `Accept: application/json` returns `401` on `prod` Authelia) is tracked in Module `m2` verification.

# ADR-003: Frontend UI Stack Modernization, Accessible Primitives, and Manifest-Only iOS PWA

## Status
Accepted

## Date
2026-12-22

## Context
Issue [#123](https://github.com/fabriziocacicia/my-firefly/issues/123) audited `my-firefly`'s frontend (`27,409` production LOC and `6,875` test LOC) at real dataset scale (`68` catalog items, `2,867` Firefly backlog splits, `285+` tags, `298` expense accounts, `27` chains, `61` people, `30` asset accounts, `2` shared subscriptions, items with `100+` historical prices) across two primary contexts:

- **iPhone 16 Pro Max (`440 × 956` portrait / `956 × 440` landscape):** accessed over HTTPS on a third-level domain behind Traefik and **Authelia** (via iOS Safari and installed `prod`-only Home Screen PWA), including in-store on weak cellular for quick price checks and meal-voucher splits.
- **Desktop (`768–900px` narrow windows and `1440px+` wide monitors):** used for receipt capture, analytics, backlog reconciliation, and account management.

Live browser inspection and multi-cycle adversarial review (including an independent cross-model review and a live Authelia expired-session probe on `prod` in [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)) identified structural limits in the current frontend foundation:
- No routing or client cache (`App.tsx` conditional rendering unmounts pages on tab switch, resetting sub-tab/search state and re-firing 6–8 API requests on return).
- Zero shared UI primitive layer (11 hand-rolled combobox/tag inputs, raw `<select>` controls inside modals/forms, viewport-based `usePortalDropdown` that ignores `visualViewport` software keyboards, and unvirtualized 285+ tag / 298+ account lists).
- Legacy toolchain drift (`package.json` on React 18 / Tailwind CSS 3.4, with 40+ `shadow-xs` and `backdrop-blur-xs` Tailwind v4 classes already present in `frontend/src` and silently ignored under Tailwind 3.4).
- No PWA manifest, Apple touch icons, safe-area inset handling, or Authelia expired-session detection (`fetch` with default `Accept: */*` triggers cross-origin `302`/`303` redirects that fail CORS as `TypeError: Load failed`, indistinguishable from offline).

## Decision

1. **Isolated Prerequisite Toolchain Upgrade (`build(frontend)` PR):**
   - Retain **React + TypeScript + Vite + Tailwind CSS + Bun** (served as static assets by `nginx:alpine`).
   - Execute an isolated, behavior-preserving upgrade PR prior to UX feature slices:
     - **React `19.2.x`** (`@types/react@^19` + updated `lucide-react`). The codebase already uses `"jsx": "react-jsx"`, `@testing-library/react@^16.3.3`, and zero `forwardRef` / `react-dom/test-utils` calls; upgrading unlocks direct `ref` props for `@base-ui/react`, avoids React 19 peer-dependency mismatches, and makes `<Activity>` available where selective state preservation helps.
     - **Tailwind CSS `4.x` (`@tailwindcss/vite`):** CSS-first `@theme` and `@custom-variant` configuration, native `@container` container queries (for sidebar/drawer-aware layouts), removal of `postcss`/`autoprefixer`/`tailwind.config.js`, and immediate activation of the existing `shadow-xs` / `backdrop-blur-xs` classes.
     - **Vite `8.x` (with `Vite 7.x` fallback):** Validate Vite 8 (Rolldown/Oxc) against `bun --bun run build` and CI `ubuntu-24.04-arm` (`oven/bun:1.4.5-alpine`, `linux/arm64` `musl`). If native `linux-arm64-musl` bindings or plugins show any CI/build friction, fall back cleanly to **Vite `7.x`**.

2. **Accessible UI Primitives via `@base-ui/react` (`v1.x`) with Surface-Complete Migration:**
   - Adopt **`@base-ui/react`** (`Dialog`, `Drawer` with `<Drawer.VirtualKeyboardProvider>` for iOS `visualViewport` software-keyboard management, inline `Combobox`, `Select`, `Popover`, and `Tabs`) rather than building custom mobile sheets, virtual-keyboard positioning, or popup-stacking engines in-house.
   - Preceded by a verification spike in `bun test` (`happy-dom` `ResizeObserver` polyfill, press-on-backdrop/release-inside and `pointercancel` regression checks, and nested `Escape` handling aligned with [#122](https://github.com/fabriziocacicia/my-firefly/issues/122)).
   - Migrate **per complete modal/surface** (upgrading `PortalSelect` internals first rather than mixing legacy `document.body` portals inside new Base UI overlays). Update `AGENTS.md` modal-hook guidelines in the foundation PR when `@base-ui/react` lands.

3. **Unified `@tanstack/*` Client Architecture:**
   - **`@tanstack/react-router` (Code-Based mode):** Programmatic `createRootRoute` / `createRoute` / `createRouter` with **no** Vite file-codegen plugin (avoiding `routeTree.gen.ts` vs `tsc && vite build` drift), built-in `createMemoryHistory` for `bun test`, typed `validateSearch` for sub-tabs and filters, shell-level per-section last-location memory, and a `replace: true` client-side redirect on `/` (`/al-volo` on mobile/landscape-touch matching PWA `start_url`, `/workbench` on desktop) that never overrides explicit URLs or subsequent resizes.
   - **`@tanstack/react-query` v5 + `@tanstack/react-query-persist-client` (`idb-keyval`):** Persisted in an isolated IndexedDB store (`firefly-companion-query-cache`, separate from `'draft_receipt_file'`, guarded when `typeof indexedDB === 'undefined'` in `happy-dom`), keyed with a `buster` including `__APP_VERSION__`. Defaults: `staleTime: 60_000`, `retry: 1` on read-only GETs (read-only timeout via `AbortSignal.any`, never aborting 15 MB HEIC uploads, full Firefly syncs, or non-idempotent write mutations), `retry: 0` on all mutations, per-render `createTestQueryClient({ retry: false })` helper, central `queryKeys.ts` invalidation matrix, shared `assetAccounts` cache in `ReceiptWorkbenchContext`, and root `<DevEnvironmentProvider>` + `<FireflySyncJobsProvider>` providers.
   - **`@tanstack/react-virtual`:** With an `initialRect` fallback for zero-geometry `happy-dom` tests; applied strictly to flat long lists (`285+` tags, `298` accounts). Stateful grouped `PriceHistory` rows use progressive rendering (`30` initial rows + `"Show all"` / auto-expand on `"Show in timeline ↓"`) so inline `SplitPriceEditor` drafts and row refs are never unmounted during scroll.

4. **Manifest-Only `prod` iOS PWA & Empirical Authelia Expired-Session Guard:**
   - Ship a **manifest-only PWA** in V1 (**no Workbox Service Worker**): `public/manifest.webmanifest` (`start_url: "/al-volo"`, `display: "standalone"`, `scope: "/"`) linked with `crossorigin="use-credentials"`, raster PNG icons (`180×180` `apple-touch-icon.png`, `192×192`, `512×512`) copied via `COPY public ./public` in `frontend/Dockerfile`, and `viewport-fit=cover` in `frontend/index.html`.
   - Harden `frontend/nginx.conf`: register `application/manifest+json` for `.webmanifest`, set `Cache-Control: no-cache` on `location = /index.html` and `location = /manifest.webmanifest`, enforce `try_files $uri =404;` + `Cache-Control: public, max-age=31536000, immutable` on `/assets/`, and configure `proxy_http_version 1.1; proxy_set_header Connection "";` on `/api/` for SSE streaming (`/api/v1/firefly-sync/jobs/stream`).
   - Implement the empirically verified Authelia guard in `frontend/src/api/client.ts` and `useFireflySyncJobs.ts` (from the live `prod` probe in [#123](https://github.com/fabriziocacicia/my-firefly/issues/123)):
     - Send `Accept: application/json` by default on all `request()` calls (including `FormData`).
     - Intercept `res.status === 401` **before** `res.json()` (Authelia returns same-origin `401` `text/html`). Do **not** blanket-match `403`, which FastAPI legitimately returns in JSON for the `[DEV]` write guard (`FIREFLY_READ_ONLY`).
     - Reserve `redirect: 'manual'` (`res.type === 'opaqueredirect'`) strictly for non-JSON `fetch` calls (e.g., Blob receipt attachment viewer) so FastAPI `307` redirects on JSON endpoints keep working.
     - Close `EventSource` cleanly on `onerror` when `readyState === 2` (`CLOSED`) and delegate session-expiry detection to the `401` from `refreshJobs()`.
   - Because day-to-day iPhone installation targets `prod` only, no runtime stack-specific manifest/icon generator is required; `[DEV]` visibility stays prominent in-app via `<DevEnvironmentProvider>` and `DevFireflyControl` whenever `APP_ENV=dev`.

## Alternatives Considered

### Alternative 1: External Framework Rewrite (`SvelteKit`, `Vue`, `Solid`, `Next.js`, `Capacitor`)
- **Pros:** Modern defaults out of the box (or native wrapper packaging with Capacitor).
- **Cons:** Measured failures are layout, IA, and state-caching defects unrelated to React itself. Rewriting `27,409` production LOC and `6,875` test LOC creates massive rework; Next.js/SSR conflicts with the static `nginx:alpine` serving model and provides no benefit to a single-user SPA; native distribution is out of scope.
- **Rejected:** High rewrite cost with zero structural UX advantage over modernizing the React foundation.

### Alternative 2: Legacy 2023 Headless Stack (`@radix-ui/*` + `vaul` + `cmdk`)
- **Pros:** Widely familiar shadcn/ui v1 pattern.
- **Cons:** Verified empirically in [#123](https://github.com/fabriziocacicia/my-firefly/issues/123): `@radix-ui/react-dialog` dismisses dialogs on `overlay pointerdown -> content pointerup` (violating `AGENTS.md`'s backdrop invariant) and intercepts capture-phase `Escape` before inner portaled pickers' `preventDefault()`; `vaul` is officially unmaintained upstream with unresolved iOS `visualViewport` keyboard bugs; `cmdk` replaces inline `<input>` controls (breaking `TabularGridView` spreadsheet `Tab` flow), imposes fuzzy ranking incompatible with `backlogProductSearch` and DAG tag pruning, and lacks virtualization.
- **Rejected:** Directly breaks repository invariants, tests, and iPhone 16 Pro Max keyboard UX.

### Alternative 3: Zero-Dependency Custom Plumbing (Custom Router, Hand-Rolled Mobile Sheets, `<div hidden>` Keep-Alive)
- **Pros:** Minimal dependency count and smallest initial diff.
- **Cons:** Reinvents non-trivial edge cases (`memoryHistory` for `happy-dom` `about:blank`, `Cmd+Click`, typed query params, `visualViewport` keyboard tracking, nested popup focus/Escape stacking). `<div hidden>` keep-alive does not survive iOS PWA cold-start eviction in weak-signal stores and keeps heavy trees mounted in mobile RAM.
- **Rejected:** Prefer maintained, domain-fit libraries (`@base-ui/react` + `@tanstack/*`) over custom infrastructure code.

### Alternative 4: Workbox Service Worker (`vite-plugin-pwa`) in V1
- **Pros:** Full offline shell precaching.
- **Cons:** Default `NavigationRoute` hijacks extensionless `/api/v1/receipts/{id}/attachments/{att_id}` navigations; precached `index.html` bypasses Authelia redirect checks when sessions expire; `autoUpdate` risks reloading mid-draft; `bun --bun run build` on Alpine `musl` introduces `workbox-build` worker hazards; and version skew conflicts with `ADR-002` lockstep releases.
- **Rejected for V1:** Manifest-only installation + `immutable` HTTP asset caching + IndexedDB-persisted React Query cover cold-start speed and weak cellular without SW hazards. Revisit only if true fully-offline operation is later required.

## Consequences
- **Zero "Not-Invented-Here" infrastructure:** Two actively maintained ecosystems (`@base-ui/react` + `@tanstack/*`) replace custom dropdown positioning, mobile sheet physics, routing, and ad-hoc fetch caching.
- **Safe incremental rollout:** Toolchain upgrade (`build(frontend)`) is isolated from UX/behavior PRs, and every overlay migration moves a complete modal surface at once with `happy-dom` regression tests.
- **Clean Authelia & iOS PWA behavior:** Expired sessions produce an actionable re-authentication prompt without losing `localStorage` or IndexedDB drafts, and hashed asset bundles stay cached in WebKit without Service Worker risk.
- **Rule update required at foundation step:** `AGENTS.md` modal-hook rules will be updated alongside Module `m2` once `@base-ui/react` passes its `happy-dom` spike and replaces the first overlay surface.
- **Docker build contract update:** `frontend/Dockerfile` drops `postcss.config.js`/`tailwind.config.js` in `m1` and adds `COPY public ./public` in `m2`.

## M2 implementation note

The [M2 foundation](../designs/mobile_and_desktop_ux_rethink.md#43-react-query-persistence--invalidation-matrix) limits persisted queries to categories, the full tag list and tag implications. Product results can contain transaction descriptions and notes, so they stay in memory alongside account data. Receipt drafts and attachments use separate storage. The [Query client](../../frontend/src/lib/queryClient.tsx) retries eligible queries once, never `SessionExpiredError` or mutations. `createTestQueryClient()` takes no arguments and disables retries.

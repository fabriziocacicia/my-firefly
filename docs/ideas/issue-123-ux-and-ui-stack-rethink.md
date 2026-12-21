# Firefly Companion Hub — UX Rethink ("Modalità Supermercato" Mobile & Cockpit Desktop)

## Problem Statement
**Come possiamo** trasformare `my-firefly` in uno strumento **istantaneo a un solo pollice su iPhone 16 Pro Max** per controlli prezzo e calcolo Buoni Pasto al volo, e contemporaneamente in un **cockpit denso, continuo e senza perdita di contesto su desktop** (stretto e largo) — mantenendo il **100% delle funzionalità accessibili** su entrambi i dispositivi e scalando senza attriti su centinaia di tag, conti e prezzi storici?

## Recommended Direction
Adottiamo la **Direzione A ("Modalità Supermercato + Wide Side-Drawers Unificati")**, costruita sopra lo stack modernizzato (`React 19.2`, `Tailwind CSS 4`, `@base-ui/react`, `@tanstack/react-router` code-based, `@tanstack/react-query` persistito su IndexedDB, `@tanstack/react-virtual`) e distribuita su iPhone 16 Pro Max come **PWA standalone (manifest-only, senza Service Worker in V1)** dietro Traefik + Authelia.

Su **iPhone 16 Pro Max**, l'app smette di essere una dashboard desktop ristretta che atterra sul `Receipt Workbench`: una **Bottom Tab Bar a 4 voci** (`Al Volo`, `Catalogo`, `Conti`, `Altro`) mette sotto il pollice la nuova vista **`Al Volo`**, dedicata esclusivamente ai due gesti reali mentre fai la spesa — **ricerca istantanea Prezzi & Deal Score** (da cache locale in `<50 ms`) e **saldo + calcolatore split Buoni Pasto / Carta** — spostando i flussi mensili o da scrivania (`Spotify/iCloud+`, `Receipt Workbench` in [`CardStreamView`](../../frontend/src/components/workbench/CardStreamView.tsx), `Music Orders`, `Sync History`) a 2 tap puliti dentro il drawer `Altro`.

Su **Desktop**, una navigazione laterale stabile (**Icon Rail `64px`** tra `768–1023px`, **Sidebar collassabile `220px`** da `>=1024px`) elimina ogni scrolling orizzontale visto oggi in [`Navbar.tsx`](../../frontend/src/components/Navbar.tsx) e ricorda l'ultima sotto-pagina/filtro per sezione. I modali centrali angusti lasciano il posto a **Wide Side-Drawers a tutta altezza (`100dvh`, `720–800px`)** con frecce `← / →` nell'header di [`PriceHistoryModal`](../../frontend/src/components/catalog/PriceHistoryModal.tsx) per confrontare prodotti in sequenza senza schiacciare le griglie né perdere modifiche inline, mentre il `Receipt Workbench` guadagna un header compatto espandibile ([`WorkbenchHeader.tsx`](../../frontend/src/components/workbench/WorkbenchHeader.tsx)) e l'anteprima foto/PDF dello scontrino affiancabile a destra.

## Resolved Decisions
1. **Conferma motore React + Upgrade Toolchain prerequisito (`build(frontend)`):** nessuno switch di framework esterno (SvelteKit, Vue, Solid, Next.js, Capacitor). In una PR dedicata prerequisito portiamo il frontend a **`React 19.2.x`**, **`Tailwind CSS 4.x`** (`@tailwindcss/vite`, `@container` nativo, attivando le oltre 40 classi `shadow-xs` / `backdrop-blur-xs` già presenti nel repo) e testiamo **`Vite 8.x`** su `oven/bun:1.4.5-alpine` (`linux/arm64` `musl`), con fallback pulito a **`Vite 7.x`** se emergono attriti coi binari nativi Rolldown.
2. **Primitive UI standard (`@base-ui/react`) al posto del trio 2023 o di plumbing custom:** scartati `@radix-ui/*` (viola l'invariante di drag-backdrop e inverte `Escape` dentro i picker portaled), `vaul` (unmaintained e buggato col `visualViewport` iOS) e `cmdk` (rompe `Tab` nella griglia scontrini e il filtro di dominio/DAG). Adottiamo `@base-ui/react` (`Dialog`, `Drawer` con `<Drawer.VirtualKeyboardProvider>`, `Combobox` inline, `Select`, `Popover`, `Tabs`), migrando **per superficie completa** dopo spike in `happy-dom` e ADR che aggiorna [`AGENTS.md`](../../AGENTS.md).
3. **Ecosistema `@tanstack/*` unificato:**
   - **`@tanstack/react-router` (code-based):** zero plugin codegen (`routeTree.gen.ts`), `createMemoryHistory` nativo per `bun test`, `validateSearch` tipizzato e memoria per sezione dell'ultima sotto-rotta.
   - **`@tanstack/react-query` v5 + `persist-client` (`idb-keyval`):** store IndexedDB isolato da `'draft_receipt_file'`, timeout solo sui GET, `retry: 0` sulle mutazioni, provider root unificati per SSE sync ([`useFireflySyncJobs.ts`](../../frontend/src/hooks/useFireflySyncJobs.ts)) e ambiente `[DEV]` ([`DevFireflyControl.tsx`](../../frontend/src/components/DevFireflyControl.tsx)), più riuso della logica Python (`receipt_refunds` + mediane di [`pricing.py`](../../backend/app/services/pricing.py)) per l'eventuale endpoint read-only di riepilogo prezzi.
   - **`@tanstack/react-virtual`:** con fallback `initialRect` per `happy-dom`, applicato alle liste piatte lunghe (`285+` tag, `298` conti); resa progressiva invece per le righe raggruppate/stateful di `PriceHistory`.
4. **Distribuzione PWA iOS `prod`-only dietro Traefik + Authelia:** manifest-only in V1 (nessun Service Worker Workbox), `<link rel="manifest" crossorigin="use-credentials">`, icone PNG Apple in `public/` copiate in [`frontend/Dockerfile`](../../frontend/Dockerfile), hardening cache/MIME/SSE in [`frontend/nginx.conf`](../../frontend/nginx.conf) e intercettazione in [`client.ts`](../../frontend/src/api/client.ts) di `401`/`403` o redirect `text/html` per gestire la scadenza sessione Authelia preservando bozze e allegati locali.
5. **Ergonomia "Precision Light" (`V6a`) inclusa subito:** `16px` sugli input via `@media (pointer: coarse)` (zero auto-zoom iOS anche in landscape `956×440`), `inputMode="decimal"` sugli importi, touch target `>=44px`, safe-area complete (`top`/`bottom`/`left`/`right`) in `prod` e `dev`, `tabular-nums` e header compatti su desktop.
6. **Segregazione feature di backlog (3 Issue separate):** `Omnibox ⌘K` ([#129](https://github.com/fabriziocacicia/my-firefly/issues/129)), `Quick Snap Draft` ([#130](https://github.com/fabriziocacicia/my-firefly/issues/130)) e `OLED Dark Mode` ([#131](https://github.com/fabriziocacicia/my-firefly/issues/131)) restano fuori dall'MVP V1 per mantenere il perimetro focalizzato.

## Key Assumptions to Validate
- [ ] **Ricerca prezzi `<50 ms` a freddo su iPhone in corsia** — validare che la cache IndexedDB combinata con il riepilogo prezzi Python fedele al dominio renda immediata la lista prezzi/deal anche con segnale mobile debole.
- [ ] **Zero conflitti tra `@base-ui/react`, `happy-dom` e tastiera iOS** — validare con spike iniziale in `bun test` (`ResizeObserver` polyfill + test anti-chiusura drag-backdrop e nested `Escape`) e verifica reale su iPhone 16 Pro Max di `<Drawer.VirtualKeyboardProvider>` e auto-hide della Bottom Bar.
- [ ] **Riautenticazione Authelia indolore nella PWA standalone** — validare su iPhone che, a cookie Authelia scaduto, il guard in [`client.ts`](../../frontend/src/api/client.ts) intercetti la sessione scaduta e consenta il re-login senza perdere bozze o stato corrente.
- [ ] **Build pulita su Alpine ARM64 (`musl`)** — validare nella PR prerequisito `build(frontend)` che `React 19.2 + Tailwind 4 (@tailwindcss/vite) + Vite 8` (o `7.x` in fallback) superino `python3 scripts/verify.py` e il job CI `docker-build` `linux/arm64`.

## MVP Scope
1. **Prerequisito Toolchain (`build(frontend)` isolata):** upgrade a `React 19.2.x`, `Tailwind CSS 4.x` (`@tailwindcss/vite`, `@container` nativo, attivazione classi v4 già presenti) e `Vite 8.x` (o `7.x` in fallback).
2. **Fondazione App, Routing, Cache & PWA iOS:**
   - `@tanstack/react-router` (code-based) con URL per sezioni/sotto-tab/filtri e memoria dell'ultima sotto-rotta per sezione.
   - `@tanstack/react-query` + persistenza IndexedDB isolata, provider root unificati per SSE sync jobs e ambiente `[DEV]`, più guard scadenza sessione Authelia.
   - PWA manifest-only (`crossorigin="use-credentials"`), icone PNG Apple in `public/` copiate nel Dockerfile, safe-area complete e hardening cache/SSE in Nginx.
3. **Shell Adattiva (`V1`) & Ergonomia "Precision Light" (`V6a`):**
   - Bottom Bar 4-tab su mobile/landscape-touch (`Al Volo`, `Catalogo`, `Conti`, `Altro`) + Icon Rail (`768–1023px`) + Sidebar collassabile (`>=1024px`).
   - Doppia densità: `@media (pointer: coarse)` con input `16px`, `inputMode="decimal"`, touch target `>=44px`; su desktop header compatti e `tabular-nums` su tutti gli importi.
4. **Vista Mobile `"Al Volo"` (Prezzi + Buoni Pasto):**
   - Ricerca rapida prodotti con prezzo pagato, prezzo normalizzato (`€/kg`, `€/L`, `€/pc`), minimo storico, Deal Score e azione `+ Log Price` in 1 tap.
   - Card compatta condivisa Buoni Pasto (saldo buoni disponibili + splitter rapido Buoni/Carta), senza Spotify/iCloud+ in prima pagina.
5. **Side-Drawers Desktop, Smart Tag Filter & Fix Layout Pagine (`V3` + `V4`):**
   - Migrazione per superficie completa a `@base-ui/react`: `PriceHistory` in Side-Drawer `100dvh` (`720–800px`) con navigazione `← / →` tra articoli e resa progressiva delle `100+` righe.
   - **Smart Tag Filter Bar** virtualizzata (`@tanstack/react-virtual`) al posto dei muri da `285+` pillole in `Catalog` e [`CatalogAnalyticsTab.tsx`](../../frontend/src/components/catalog/CatalogAnalyticsTab.tsx).
   - `Receipt Workbench`: header riepilogativo collassabile, viewer allegati in-app (affiancabile a destra su desktop largo, anti-trappola senza tasto Indietro su PWA iOS, Blob pre-caricato per Share) e riuso di `CardStreamView` su mobile.
   - Fix responsive con `@container` per barre ricerca/filtri e tabelle a `768–900px` ([`ExpenseAccountsTab.tsx`](../../frontend/src/components/accounts/ExpenseAccountsTab.tsx), `Backlog`, `Analytics`).

## Not Doing (and Why)
- **Omnibox / Command Palette universale `⌘K` (`V2`)** — *Rimandata a [#129](https://github.com/fabriziocacicia/my-firefly/issues/129):* la vista `"Al Volo"` e i filtri persistenti risolvono già gran parte della velocità d'accesso; includerla subito allargherebbe troppo l'MVP.
- **Ponte foto scontrino Mobile→Desktop "Quick Snap Draft" (`V5`)** — *Rimandata a [#130](https://github.com/fabriziocacicia/my-firefly/issues/130):* richiede di definire e testare stati di bozza parziale (`0` righe) lato backend/API, meglio trattarla come feature verticale autonoma dopo il nuovo guscio UI.
- **OLED Dark Mode (`V6b`)** — *Rimandata a [#131](https://github.com/fabriziocacicia/my-firefly/issues/131):* raddoppierebbe i token colore e le verifiche di contrasto su `~27k` righe di UI esistente; prima stabilizziamo gerarchia e componenti in "Precision Light".
- **Split-Pane Master-Detail fisso a 2 colonne su Desktop (`Direzione C / 2B`)** — *Scartato:* su `1280–1440px` schiaccia le liste/tabelle a `~500px` e rischia perdite accidentali di modifiche inline in [`SplitPriceEditor.tsx`](../../frontend/src/components/catalog/SplitPriceEditor.tsx).
- **Service Worker Workbox (`vite-plugin-pwa`) in V1** — *Scartato per ora:* introduce rischi con i redirect di Authelia, gli allegati `/api/` e il lockstep `ADR-002`, mentre cache HTTP `immutable` Nginx + React Query su IndexedDB coprono già avvio rapido e rete debole.
- **Scorciatoie tastiera avanzate per data-entry massivo desktop & riscrittura in altri framework** — *Esclusi nell'intento.*

## Open Questions
- **Rotta `/` su Safari mobile non-PWA:** la PWA userà `start_url: "/al-volo"`, ma aprendo la root `/` da Safari su iPhone vogliamo comunque atterrare su `"Al Volo"` oppure mantenere `/` → `/workbench` su tutti i browser lasciando `/al-volo` esplicita e nel manifest?
- **Risposta esatta di Authelia a cookie scaduto su `fetch('/api/v1/...')`:** verificare dal vivo se risponde `401`, `302` (CORS/opaco) o `200 text/html` per tarare esattamente il guard in [`client.ts`](../../frontend/src/api/client.ts).

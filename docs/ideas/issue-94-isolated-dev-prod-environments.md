# Ambienti Isolati prod (GHCR) e dev (Locale) con Firefly Read-Only Guard

## Problem Statement
Come potremmo far convivere `prod` (immutabile da release GHCR) e `dev` (da branch PR locale) sullo stesso Mac-server, garantendo che nessuna migrazione Alembic, test su PR o clic distratto possa danneggiare il DB di produzione o sporcare l'unica istanza reale di Firefly III?

## Recommended Direction
Separiamo fisicamente e operativamente i due ambienti sullo stesso Mac-server con due stack Docker Compose indipendenti (progetti, reti, container, porte e directory dati disgiunti), sfruttando il fatto che [`frontend/nginx.conf`](../../frontend/nginx.conf) fa già proxy relativo di `/api/` verso il proprio servizio `backend` interno e [`frontend/src/api/client.ts`](../../frontend/src/api/client.ts) usa `/api/v1` relativo (compatibile sia con `IP:porta` in LAN sia con una futura esposizione tramite Traefik).

- **`prod` (zero git, zero build locale, zero bind-mount di codice):** sul Mac-server vivono solo `docker-compose.prod.yml`, `.env` e la cartella `./data` già esistente. Le immagini `linux/arm64` di backend e frontend vengono pubblicate su GHCR esclusivamente dal workflow [`.github/workflows/release.yml`](../../.github/workflows/release.yml) sul runner gratuito `ubuntu-24.04-arm` quando viene tagliata una release (mai su `:main`), e aggiornate sul Mac-server solo su upgrade esplicito preceduto da un backup SQLite automatico del DB di `prod`.
- **`dev` (singolo clone git + build locale pulita):** sul Mac-server risiede un solo clone git per fare checkout dei branch PR e build locale con `docker compose up -d --build` (senza bind-mount del codice sorgente, rispecchiando il packaging di `prod`) su porte, container e directory dati isolati. Uno script sull'host clona a caldo il DB di `prod` in `dev` via `sqlite3.backup()` (sicuro in modalità WAL, ripulendo eventuali `-wal`/`-shm` residui) e duplica gli scontrini con cloni APFS `cp -cR` (zero spazio extra, con fallback a copia standard e flag `--no-receipts`), verificando sempre che i percorsi DB di `prod` e `dev` siano disgiunti.
- **Firefly Read-Only Guard (`APP_ENV=dev`):** un event hook direttamente sull'`httpx.AsyncClient` di [`FireflyClient`](../../backend/app/services/firefly.py) blocca alla radice qualsiasi chiamata non-`GET` (`POST`/`PUT`/`PATCH`/`DELETE`) verso Firefly III di default. Lo stato del toggle vive solo in memoria (torna sempre in sola lettura al riavvio) con auto-relock automatico dopo 15 minuti (e blocco manuale immediato). Quando le scritture sono bloccate, il backend logga metodo, URL e payload JSON (dry-run snello) e restituisce un errore esplicito in UI. Una barra `DEV` ben visibile sopra la [`Navbar`](../../frontend/src/components/Navbar.tsx) (e il prefisso `[DEV]` nel `<title>` della tab browser) mostra sempre ambiente e stato lettura/scrittura con il toggle a portata di clic.
- **Segregazione delle PR (squash-merge):** per mantenere separati i concern CI e applicativi, il lavoro viene consegnato in due PR distinte:
  1. **PR 1 (`ci(...)`):** pubblicazione delle immagini `linux/arm64` su GHCR in `.github/workflows/release.yml` al taglio di una release.
  2. **PR 2 (`feat(...)` — [#94](https://github.com/fabriziocacicia/my-firefly/issues/94)):** configurazione isolata `prod`/`dev`, Firefly read-only guard + banner/toggle UI + log dry-run snello, script snapshot WAL-safe/APFS e guardrail pre-upgrade di `prod`.

## Resolved Decisions
1. **Tag GHCR in `docker-compose.prod.yml`:** `:latest` di default (aggiornato esclusivamente al taglio delle release), con possibilità di override via variabile d'ambiente per pinnare `vX.Y.Z` in caso di rollback.
2. **Porte di default per `dev`:** `5174` (frontend) e `8001` (backend), affiancate a `5173` / `8000` di `prod`.
3. **Durata auto-relock del toggle scritture in `dev`:** `15` minuti (con possibilità di ri-bloccare subito manualmente).
4. **Modalità di build in `dev`:** `docker compose up -d --build` pulito (nessun bind-mount del codice sorgente neppure in `dev`, allineato al packaging dei Dockerfile di `prod`).

## Key Assumptions to Validate
- [ ] **Visibilità iniziale package GHCR:** al primo push di un nuovo package su GHCR da Actions, verificare se il package nasce privato nelle impostazioni GitHub (nel caso va impostato su *Public* una volta affinché il Mac-server possa eseguire `docker pull` senza PAT/login) e includere la label `org.opencontainers.image.source`.
- [ ] **Build nativa `linux/arm64` su `ubuntu-24.04-arm`:** verificare che [`backend/Dockerfile`](../../backend/Dockerfile) (`python:3.13-slim`, `uv`, `pillow-heif`) e [`frontend/Dockerfile`](../../frontend/Dockerfile) (`oven/bun:1.4.5-alpine`, `nginx:alpine`) buildino senza errori su `ubuntu-24.04-arm`.
- [ ] **Comportamento job asincroni ed endpoint con scritture bloccate:** verificare che [`firefly_sync_jobs.py`](../../backend/app/services/firefly_sync_jobs.py) e gli endpoint sincroni gestiscano l'eccezione del write gate restituendo HTTP `403` (o stato job `failed` leggibile) senza lasciare scritture parziali o incoerenti nel DB di `dev`.
- [ ] **Snapshot a caldo WAL + APFS su Mac-server:** validare `sqlite3.backup()` mentre `prod` è in esecuzione (e rimozione di eventuali `-wal`/`-shm` residui in `dev`) insieme a `cp -cR` sullo stesso volume APFS dell'host macOS.

## MVP Scope
**In (PR 1 — `ci(...)`):**
- Job `publish-images` in `.github/workflows/release.yml` su `ubuntu-24.04-arm` (eseguito solo su release reale, mai in `dry_run` né su `:main`), che pubblica `backend` e `frontend` su GHCR con tag `vX.Y.Z` e `:latest`.

**In (PR 2 — `feat(...)`, Issue [#94](https://github.com/fabriziocacicia/my-firefly/issues/94)):**
- Configurazione Docker Compose separata per `prod` (solo immagini GHCR, zero bind-mount di codice, compatibile con `./data` esistente) e `dev` (build locale pulita, porte/container/rete/dati separati).
- `APP_ENV` (`prod` | `dev`) + write gate HTTP in `FireflyClient` (sola lettura di default in `dev`, stato in memoria + auto-relock a 15 minuti) + log strutturato dry-run (metodo/URL/payload) + endpoint stato/toggle.
- Banner `DEV` persistente + stato lettura/scrittura + toggle in UI + `[DEV]` nel `<title>`.
- Script di snapshot a caldo `prod` → `dev` (WAL-safe + cloni APFS scontrini con fallback e `--no-receipts`) + guardrail percorsi DB disgiunti + backup pre-upgrade di `prod`.
- Aggiornamento `README.md`, `.env.example` e `CHANGELOG.md`.

## Not Doing (and Why)
- **Terzo ambiente `test` in Docker** — i test automatici (`pytest` / `bun test`) girano già isolati in memoria; mantenere un terzo stack sarebbe solo overhead senza beneficio.
- **Immagini Docker `:main` o per-PR su GHCR** — `prod` deve aggiornarsi solo su release intenzionali; per le PR la build locale in `dev` è più rapida e controllabile.
- **UI dedicata "Dry-Run Inspector"** — over-engineering rispetto al bisogno; il log del payload lato backend unito a un messaggio di errore chiaro in UI copre già il caso d'uso.
- **Configurazione Traefik / Cloudflare** — fuori perimetro della issue #94; l'architettura evita comunque scelte che la ostacolino (proxy relativo `/api/`).
- **Autenticazione sul toggle `DEV`** — ambiente su LAN privata monoutente; stato in memoria + auto-relock a 15 minuti proteggono già dall'errore umano.
- **Seconda istanza di Firefly III** — vincolo esplicito dell'infrastruttura esistente.

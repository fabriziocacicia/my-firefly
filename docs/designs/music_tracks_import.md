# Spec: Music Store Classification, Order Entry & Historical Track Recognition — V1

*   **Author:** Fabrizio & Antigravity
*   **Status:** Accepted (Implemented)
*   **Date:** 2026-12-11
*   **Issue:** [#40](https://github.com/fabriziocacicia/my-firefly/issues/40) — *feat: massive import of bought tracks*
*   **Intent:** [issue-40-music-tracks-import.md](../intent/issue-40-music-tracks-import.md)

--------------------------------------------------------------------------------

## 1. Objective & Scope

`my-firefly` currently optimizes itemized receipt entry for physical stores and supermarkets (`Receipt Workbench`) and links unlinked Firefly III splits to a canonical grocery `Product` catalog (`Firefly Backlog`). Digital DJ music purchases across **Beatport**, **Traxsource**, **Qobuz**, and **Bandcamp** follow a completely different workflow:

- Orders can contain 1 to 35+ unique tracks (never re-purchased as recurring grocery items).
- On Firefly III, an order is already modeled as a single `withdrawal` transaction group with one split per track, `category: "Music"`, and tags `["DJ", "Track"]`.
- Entering 25–35 splits manually in Firefly III is slow and error-prone, while letting those splits appear in the grocery `Firefly Backlog` pollutes product matching.

### Goals (V1)

1. **Music Store Account Classification:** Add `AccountRole.MUSIC_STORE` (`music_store`) to `AccountMetadata` with an explicit provider binding (`beatport` | `traxsource` | `qobuz` | `bandcamp`) in `Accounts & Chains`.
2. **Unified Track-by-Track Manual Order Entry (`Music Orders`):** Provide a dedicated page (separate from `Receipt Workbench`) featuring a single editable manual track-by-track order form usable across all 4 configured music stores (the primary entry flow for **Qobuz** and **Bandcamp**, and always available for **Beatport** and **Traxsource**).
3. **Bulk Receipt Pre-Fill (Beatport & Traxsource):** Add an optional *Import from Receipt* panel shown **only for Beatport and Traxsource** (supporting both copy-pasted email text and file upload `.rtf`/`.txt`/`.eml`, with contextual per-store instructions) that parses the receipt and populates the **exact same manual form** so the user inspects, adjusts, and confirms every field before posting to Firefly III.
4. **Idempotent Historical Recognition (*Import-and-Forget*):** Recognize and index the ~53 existing `DJ` + `Track` orders already stored in Firefly III across the 4 accounts (115 splits observed in discovery) without ever rewriting Firefly III, keep `music_store` accounts isolated from the grocery `Firefly Backlog`, and display recognized and newly created orders uniformly in `Music Orders`.
5. **Analytics-Ready Data Model:** Persist orders and track lines in dedicated tables (`music_order`, `music_order_track`) ready for future per-track cost analytics (by store and overall).

### Out of Scope (Deferred / V2 Backlog)

- **Per-Track Cost Analytics & Charts:** Time-series / average price-per-track visualizations by store and aggregated across all stores (deferred to a follow-up issue; schema is designed to support it directly).
- **Format Upgrade Transactions:** Separate WAV/AIFF upgrade charges on music store accounts (excluded from V1 creation and markable as excluded if needed).
- **Multi-Currency Firefly FX Handling:** All transactions posted to Firefly III use EUR only (matching Revolut's EUR charge), with no foreign-currency split metadata.
- **Bulk Receipt Parsers for Qobuz & Bandcamp:** Qobuz email receipts omit per-track prices while Qobuz web invoices omit track titles, and Bandcamp purchases are almost exclusively single tracks; both use the unified manual form in V1.
- **Additional Stores Beyond the 4 Configured Providers:** Only `beatport`, `traxsource`, `qobuz`, and `bandcamp` are supported in V1.

--------------------------------------------------------------------------------

## 2. Critical User Journeys (CUJs)

### CUJ 1: Classify Music Store Accounts in `Accounts & Chains`
*   **Given:** Beatport, Traxsource, Qobuz, and Bandcamp exist as Firefly III expense accounts.
*   **When:** The user opens `Accounts & Chains`, classifies each of those 4 accounts as `Music Store`, and selects its `music_store_provider` (`Beatport`, `Traxsource`, `Qobuz`, or `Bandcamp` — auto-preselected from the account name when free, with already-assigned providers disabled so each provider maps 1-to-1 to at most one expense account and duplicate API assignments return `409 Conflict`).
*   **Then:** The account displays a dedicated `Music Store (<Provider>)` badge, appears in the `Music Orders` store selector, and its splits are automatically excluded from the grocery `Firefly Backlog`.

### CUJ 2: Manual Track-by-Track Entry (Qobuz, Bandcamp, or Any Music Store)
*   **Given:** The user selects `Qobuz` or `Bandcamp` (or prefers manual entry for Beatport/Traxsource) in `Music Orders → New Order`.
*   **When:** The user picks the source asset account (e.g., `Trade Republic`, `Revolut`), date/time, optional `External Order ID`, and adds one or more rows (`Track Name`, `Track | Album`, `Price (€)` — or enters a `Total Paid (€)` and clicks proportional/equal distribution).
*   **Then:** The companion app verifies `sum(tracks) == total`, posts a single multi-split `withdrawal` transaction to Firefly III, saves the local `MusicOrder` + `MusicOrderTrack` rows with `origin = "companion"`, and shows the created order in `Orders History`.

### CUJ 3: Bulk Receipt Pre-Fill for Beatport & Traxsource
*   **Given:** The user selects `Beatport` or `Traxsource` in `Music Orders → New Order`.
*   **When:** The user reads the store-specific contextual hint, either pastes the confirmation email text or drops a `.rtf` / `.txt` / `.eml` file, and clicks **Parse & Fill Form**.
*   **Then:** The parser extracts purchase date/time, external order/invoice ID, track names, audio formats (when present), and EUR line prices proportionally allocated from the receipt total (including discounts, VAT, and USD→EUR conversion). If a matching `external_order_id` or `(store, date, total)` already exists locally, a non-blocking duplicate warning is displayed. Every extracted field populates the **same editable manual form** for inspection and adjustment before submitting to Firefly III.

### CUJ 4: Idempotent Historical Recognition (*Import-and-Forget*)
*   **Given:** Firefly III already holds historical orders across Beatport (6), Traxsource (11), Qobuz (21), and Bandcamp (15).
*   **When:** The user triggers **Sync Historical Orders from Firefly** in `Music Orders → Orders History` (or when an order already exists in Firefly before the companion app was used).
*   **Then:** The backend queries Firefly III for the configured `music_store` accounts, imports transaction groups matching `DJ` + `Track` tags idempotently (`origin = "firefly_import"`), leaves Firefly III 100% untouched, and ignores unrelated transactions on those accounts (e.g. format upgrades without `DJ` + `Track`).

### CUJ 5: Unified `Orders History` & Exception Exclusion
*   **Given:** Historical (`firefly_import`) and newly created (`companion`) orders coexist in `music_order`.
*   **When:** The user browses `Music Orders → Orders History`, filters by store, expands an order to inspect its track splits and unit prices, or toggles **Exclude from track stats** (`is_excluded`) on a non-track edge case.
*   **Then:** Both origins render identically with full track breakdowns, exclusion state persists locally without touching Firefly III, and if a transaction group is later deleted in Firefly III, the deletion mirroring flow removes the local `MusicOrder` cleanly.

--------------------------------------------------------------------------------

## 3. Firefly III Contract & Historical Recognition

### 3.1 Creation Payload Contract (`POST /api/v1/transactions`)

Based on direct read-only inspection of the 53 existing transaction groups (115 splits) in Firefly III:

| Field | Value / Rule |
| :--- | :--- |
| `apply_rules` | `true` |
| `error_if_duplicate_hash` | `false` |
| `group_title` | Omitted (`null`) for single-track orders (`len(tracks) == 1`) so Firefly displays the split description directly (`"Acquisto Traccia: <track_name>"` / `"Acquisto Album: <track_name>"`); `"Acquisto tracce"` by default (editable) for multi-track orders (`len(tracks) >= 2`) |
| Split `type` | `"withdrawal"` |
| Split `date` | ISO-8601 datetime in `Europe/Rome` timezone (e.g. `2026-11-01T01:03:00+01:00`) |
| Split `amount` | Formatted `"%.2f"` in EUR; `foreign_amount` / `foreign_currency_code` omitted (`null`) |
| Split `description` | `"Acquisto Traccia: <track_name>"` when `item_kind == "track"`, `"Acquisto Album: <track_name>"` when `item_kind == "album"` |
| Split `source_id` | Selected Firefly asset account ID (e.g. `Trade Republic`, `Revolut`) |
| Split `destination_id` | Selected Music Store Firefly expense account ID |
| Split `category_name` | `"Music"` |
| Split `tags` | `["DJ", "Track"]` |
| Split `notes` | Optional user notes (default `null`) |

### 3.2 Exact Integer-Cent Proportional Allocation

To ensure `sum(track.amount_cents) == total_cents` without rounding drift when applying discounts, VAT, or USD→EUR totals:

- Compute integer weights `w_i` from each track's listed price cents (or `w_i = 1` for equal split when weights are zero/missing).
- Use the **Largest Remainder (Hamilton) method** in integer cents:
  1. `base_i = (total_cents * w_i) // sum(w)`
  2. Distribute `remainder = total_cents - sum(base_i)` cents (`+1` cent each) to tracks sorted by descending `(total_cents * w_i) % sum(w)`, breaking ties by track position (`0, 1, ...`).
- Example verified against real Beatport receipt `#62683259` (26 tracks, `€38.95` subtotal, `€47.52` total): produces `22 × €1.83 + 4 × €1.82 = €47.52`, matching the existing manual entry `#3777` in Firefly III to the cent.

### 3.3 Historical Recognition & Isolation Rules

1. **Account Scope:** Only Firefly expense accounts classified with `role == AccountRole.MUSIC_STORE` are scanned.
2. **Matching Rule:** A Firefly transaction group is imported as a `MusicOrder` (`origin = "firefly_import"`) if **at least one** split in the group:
   - has `type == "withdrawal"`,
   - has `destination_id` matching the configured `music_store` account, and
   - carries both `"DJ"` and `"Track"` in `tags` (matched case-insensitively).
   - *Tolerance:* Individual splits missing `category_name == "Music"` (observed on Beatport `#3777`) are still imported cleanly as long as the tags match.
3. **Track Name & Kind Extraction:**
   - Prefix `"Acquisto Album:"` (case-insensitive) → `item_kind = "album"`, strip prefix and trim into `track_name`.
   - Prefix `"Acquisto Traccia:"` (case-insensitive) → `item_kind = "track"`, strip prefix and trim into `track_name`.
   - Fallback without known prefix → `item_kind = "track"`, keep `description.strip()`.
4. **Idempotency & Non-Mutation:** Keyed on unique `firefly_transaction_id`. Re-running sync upserts metadata/tracks for `firefly_import` orders without duplicating rows and **never** calls `PUT`/`POST`/`DELETE` on Firefly III. Existing `companion` rows are left intact unless deleted in Firefly.
5. **Backlog Isolation:** `firefly_backlog.py` excludes `FireflySyncedSplit` rows whose `firefly_expense_account_id` belongs to an `AccountMetadata` row with `role == AccountRole.MUSIC_STORE` (both in attention queues and store/chain/split listings).
6. **Deletion Mirroring:** `firefly_deletions.py` deletes local `MusicOrder` rows (cascading `MusicOrderTrack`) when `firefly_transaction_id` is present in confirmed `FireflyDeletions.groups`.

--------------------------------------------------------------------------------

## 4. Bulk Receipt Parsers (Beatport & Traxsource)

Parsers run server-side in `backend/app/services/music_parsers.py` using Python standard library modules only (zero new runtime dependencies).

### 4.1 Input Normalization Layer

- **Raw pasted text:** Normalized line endings (`\r\n` / `\r` → `\n`), stripped non-breaking spaces (`\xa0` → space), preserves Markdown link labels if pasted from rich email clients.
- **`.txt`:** Decoded as UTF-8 (with `latin-1` fallback).
- **`.eml`:** Parsed via stdlib `email.message_from_bytes` (`policy=email.policy.default`): extracts `Date` header and prefers `text/plain` body (falling back to stripped `text/html` if `text/plain` is absent).
- **`.rtf`:** Pure-Python RTF-to-text converter handling `\'xx` (`cp1252`), `\uN` Unicode escapes, `\par`/`\line`/escaped newlines, and skipping control destinations (`\fonttbl`, `\colortbl`, `\expandedcolortbl`, `\stylesheet`, `\info`, `\pict`, `\fldinst`). Verified against real macOS Mail `.rtf` export of Traxsource receipts.

### 4.2 Traxsource Parser

Expected receipt markers (`Itemized Receipt`, `Order Number:`, `Purchased on:`, `$<price>`, `Total (EUR): €<total>`):

- **Order ID:** `Order Number:\s*(txn_[A-Za-z0-9]+|\S+)`
- **Date & Time:**
  - Primary: Email `Date:` header (e.g. `17 November 2026 at 17:35:24 CET` or RFC 2822) → converted to `Europe/Rome` date + `HH:MM`.
  - Fallback (pasted body without email header): `Purchased on:\s*([A-Za-z]+ \d{1,2}(?:st|nd|rd|th)?, \d{4})` → date with `time = None` (user can edit in form).
- **Tracks:** Triplets of non-empty lines between `Purchased on:` and `Discount:` / `Order Total`:
  1. `<Release Name>`
  2. `<Artist> - <Title (Mix)> - <Label>`
  3. `$<usd_price>`
  - Strips the trailing `" - <Label>"` segment (confirmed: labels are not needed) by splitting line 2 at the **last** `" - "` to keep `<Artist> - <Title (Mix)>` intact even when titles contain `" - "` (e.g. `Shermanology - OK - Cool - Aight feat. Conquer Jones - Hot Creations` → `Shermanology - OK - Cool - Aight feat. Conquer Jones`, editable in the form).
- **Totals & Allocation:** Extracts `Total (EUR): €<amount>`. Uses listed `$<usd_price>` values as proportional weights to compute integer EUR cents per track summing exactly to `Total (EUR)`.

### 4.3 Beatport Parser

Expected receipt markers (`Invoice Number:`, `Purchase Date:`, `Tracks`, `Subtotal`, `Total`):

- **Invoice ID:** `Invoice Number:\s*#?(\d+)`
- **Date & Time:**
  - `Purchase Date:\s*(\d{2}/\d{2}/\d{4}\s+\d{1,2}:\d{2}:\d{2}\s+[AP]M)` parsed as US `MM/DD/YYYY hh:mm:ss AM/PM` in **UTC** and converted to `Europe/Rome` (`11/01/2026 12:03:36 AM UTC` → `2026-11-01 01:03`).
- **Tracks:** 5-line blocks between `Tracks` and `Subtotal`:
  1. `<Numeric Track ID>` (`^\d+$`)
  2. `<Title>`
  3. `<Artist>`
  4. `<Format>` (`FLAC | WAV | AIFF | MP3 | ALAC | AAC`)
  5. `€<eur_price>`
  - Canonical `track_name = f"{artist} - {title}"`, plus structured `artist`, `title`, `audio_format`.
- **Totals & Allocation:** Beatport per-track `€<eur_price>` values are already post-discount (`Subtotal` equals their sum; `Discounts` is informational). `Total` includes `VAT`. Allocates `Total` proportionally across tracks using listed `€<eur_price>` weights so the sum matches `Total` to the cent.

### 4.4 Contextual Store Hints & Duplicate Check

- Each provider returns a concise `import_hint` in `GET /api/v1/music-orders/stores`:
  - **Beatport:** *"Paste the Beatport email receipt or upload `.eml`/`.rtf`/`.txt`. Includes track titles, formats, VAT, and exact EUR total."*
  - **Traxsource:** *"Paste the Traxsource confirmation email or export it as `.rtf`/`.txt`/`.eml` (keep the email header to auto-fill time). Discounts, VAT, and EUR total are split proportionally."*
  - **Qobuz / Bandcamp:** *"Track-by-track manual entry. Use the form below to add tracks and split or set each track's EUR price."*
- `POST /api/v1/music-orders/parse` checks `music_order` for matching `(store_provider, external_order_id)` or `(store_account_id, purchase_date, total_cents)` and returns `duplicate_warning` when found so the user avoids double-posting.

--------------------------------------------------------------------------------

## 5. Data Model & Migration (`0020_music_store_orders.py`)

### 5.1 `AccountMetadata` Extension

- Add `AccountRole.MUSIC_STORE = "music_store"` to `app/models/company.py`.
- Add `music_store_provider: Optional[str] = Field(default=None, index=True)` to `AccountMetadataBase` (valid values when `role == AccountRole.MUSIC_STORE`: `"beatport"`, `"traxsource"`, `"qobuz"`, `"bandcamp"`; `None` for all other roles), backed by a partial unique index `uq_account_metadata_music_store_provider` (`WHERE music_store_provider IS NOT NULL`) added in `0021_unique_music_store_provider.py` so each provider can be linked to at most one Firefly expense account.

### 5.2 New Tables (`app/models/music_order.py`)

```python
class MusicOrder(SQLModel, table=True):
    __tablename__ = "music_order"

    id: Optional[int] = Field(default=None, primary_key=True)
    firefly_transaction_id: int = Field(unique=True, index=True)
    store_account_id: int = Field(index=True)
    store_provider: str = Field(index=True)  # beatport | traxsource | qobuz | bandcamp
    source_account_id: Optional[int] = Field(default=None)
    source_account_name: Optional[str] = Field(default=None)
    purchase_date: date = Field(index=True)
    purchase_time: Optional[str] = Field(default=None)  # HH:MM
    group_title: Optional[str] = Field(default=None)
    total_cents: int
    external_order_id: Optional[str] = Field(default=None, index=True)
    origin: str = Field(default="companion", index=True)  # companion | firefly_import
    is_excluded: bool = Field(default=False, index=True)
    notes: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class MusicOrderTrack(SQLModel, table=True):
    __tablename__ = "music_order_track"

    id: Optional[int] = Field(default=None, primary_key=True)
    music_order_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("music_order.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    transaction_journal_id: Optional[int] = Field(default=None, index=True)
    position: int = Field(default=0)
    track_name: str
    artist: Optional[str] = Field(default=None)
    title: Optional[str] = Field(default=None)
    audio_format: Optional[str] = Field(default=None)
    item_kind: str = Field(default="track")  # track | album
    amount_cents: int
```

### 5.3 Future Analytics Readiness (V2)

With this schema, future per-store and cross-store track cost analytics require zero schema migration:

```sql
SELECT o.store_provider, o.purchase_date, t.amount_cents
FROM music_order_track t
JOIN music_order o ON o.id = t.music_order_id
WHERE o.is_excluded = 0 AND t.item_kind = 'track';
```

--------------------------------------------------------------------------------

## 6. API Contract & Frontend Architecture

### 6.1 Backend Endpoints (`/api/v1/music-orders`)

| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/v1/music-orders/stores` | Lists Firefly expense accounts classified as `music_store` with `provider`, `supports_bulk_import` (`true` for Beatport/Traxsource, `false` for Qobuz/Bandcamp), and contextual `import_hint`. |
| `POST /api/v1/music-orders/parse` | Accepts `multipart/form-data` (`store_account_id`, optional `raw_text`, optional `file`) for Beatport/Traxsource; returns normalized pre-fill draft (`purchase_date`, `purchase_time`, `external_order_id`, `total_cents`, `tracks[]`, `warnings[]`, `duplicate_warning`). |
| `POST /api/v1/music-orders` | Validates non-empty tracks, positive EUR amounts, and `music_store` role; pushes multi-split transaction to Firefly III; persists `MusicOrder` + `MusicOrderTrack` with `origin="companion"`. |
| `GET /api/v1/music-orders` | Lists stored orders (filterable by `store_account_id`, `provider`, `include_excluded`), ordered newest first, with embedded `tracks[]`. |
| `POST /api/v1/music-orders/sync` | Performs idempotent historical recognition from Firefly III across all configured `music_store` accounts (`created`, `updated`, `skipped_non_track` counts). |
| `PATCH /api/v1/music-orders/{order_id}` | Updates local metadata (`is_excluded`, `notes`) without mutating Firefly III. |

### 6.2 `Accounts & Chains` Updates

- Update `classification.py`, `accounts.py`, `roleUtils.ts`, `AccountClassificationModal.tsx`, and `ExpenseAccountsTab.tsx` to support `music_store` role and mandatory `music_store_provider` dropdown (`beatport`, `traxsource`, `qobuz`, `bandcamp`) when `music_store` is selected.
- Exclude `music_store` accounts from `GET /api/v1/categories` (same as `chain` / `person`, since music orders are always categorized as `"Music"` on Firefly).

### 6.3 Frontend Page (`MusicOrdersPage.tsx`)

- Confirmed dedicated top-level tab in `Navbar.tsx` / `App.tsx`: **`Music Orders`** (`music-orders`).
- Empty-state guard if no expense accounts are classified as `music_store`, linking directly to `Accounts & Chains`.
- **Sub-tab 1 — `New Order`:**
  1. **Store Selector** (configured `music_store` accounts only).
  2. **Contextual Hint Banner** tailored to the selected provider.
  3. **Bulk Receipt Pre-Fill Panel (rendered only when selected store is `beatport` or `traxsource`):** collapsible/inline card with paste textarea + `.rtf`/`.txt`/`.eml` file drop/picker and **Parse & Fill Form** button. Parsing overwrites/populates the manual form below and highlights any duplicate warning.
  4. **Unified Manual Order Form (always rendered):**
     - Header fields: `Source Asset Account`, `Purchase Date`, `Purchase Time (optional)`, `Group Title` (auto-defaults to `"Acquisto tracce"` when `tracks.length >= 2`, omitted/`null` for single-track orders so Firefly displays `"Acquisto Traccia: <name>"` / `"Acquisto Album: <name>"` directly, editable), `External Order ID (optional)`, `Notes (optional)`.
     - Optional **Distribute Total (€)** helper bar: enter final EUR total and click *Distribute Equally* or *Distribute Proportionally* to recalculate all track amounts to the exact cent.
     - Editable track table/cards: `Track Name`, `Type (Track | Album)`, `Format`, `Price (€)`, add/remove track row, keyboard-friendly fast entry.
     - Live summary (`Track count`, `Total (€)`) + **Create Transaction in Firefly** submit button.
- **Sub-tab 2 — `Orders History`:**
  - Toolbar with store filter + **Sync Historical Orders from Firefly** button and sync summary banner.
  - Order cards/rows showing date, store badge, origin badge (`Companion` vs `Firefly Import`), track count, average price per track, total EUR, expandable track list, and `Exclude from stats` toggle.

--------------------------------------------------------------------------------

## 7. Tech Stack, Commands, Project Structure, Code Style, Testing & Boundaries

### Tech Stack
- **Backend:** Python 3.13, FastAPI, SQLModel, SQLAlchemy, Alembic, `httpx`, `pytest` (managed via `uv`). No new Python packages needed.
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, `lucide-react`, `bun test` (managed via `bun`). No new npm packages needed.
- **Database:** SQLite (`companion.db`) via Alembic migrations.

### Verification Commands
```bash
python3 scripts/check_version_sync.py
cd backend && uv lock --check && uv run pytest
cd frontend && bun test && bun --bun run build
```

### Project Structure (Planned Additions & Edits)
```text
backend/
  app/
    models/company.py               # AccountRole.MUSIC_STORE + music_store_provider
    models/music_order.py           # MusicOrder, MusicOrderTrack, API schemas
    services/classification.py      # Resolve music_store_provider
    services/music_parsers.py       # Pure-Python RTF/EML/text parsers (Beatport, Traxsource) + cent allocator
    services/music_orders.py        # Firefly create, idempotent historical sync, order queries
    services/firefly_backlog.py     # Exclude music_store accounts from grocery Backlog
    services/firefly_deletions.py   # Remove MusicOrder when Firefly transaction group is deleted
    api/v1/music_orders.py          # /api/v1/music-orders router
    api/v1/accounts.py              # Persist/validate music_store_provider
    api/v1/categories.py            # Exclude music_store from grocery category suggestions
    api/router.py                   # Register music_orders router
  migrations/versions/
    0020_music_store_orders.py      # Add music_store_provider + music_order + music_order_track
    0021_unique_music_store_provider.py  # Enforce 1-to-1 partial unique index on music_store_provider
  tests/
    test_music_parsers.py           # Golden sample tests (Beatport, Traxsource RTF & text) + allocator tests
    test_music_orders.py            # Create, historical sync, backlog isolation, deletion mirroring
frontend/
  src/
    types/index.ts                  # MusicStoreProvider, MusicOrder types, AppTab
    api/client.ts                   # api.musicOrders.*
    components/accounts/roleUtils.ts
    components/accounts/AccountClassificationModal.tsx
    components/accounts/ExpenseAccountsTab.tsx
    components/music/BulkReceiptImportPanel.tsx
    components/music/MusicOrderForm.tsx
    components/music/MusicOrdersHistoryTab.tsx
    pages/MusicOrdersPage.tsx
    components/Navbar.tsx
    App.tsx
```

### Code Style
Follow existing service/model patterns (explicit typing, small pure helpers for parsing and cent allocation, concise docstrings, no duplicated logic across parsers or UI views):

```python
def allocate_cents_proportionally(total_cents: int, weights: Sequence[int]) -> list[int]:
    """Allocate `total_cents` across items using largest-remainder integer math."""
    ...
```

### Testing Strategy
- **Unit tests (`test_music_parsers.py`):** Anonymized golden fixtures mirroring the real Traxsource `.rtf` + pasted text and Beatport pasted text receipts, edge cases (titles containing `" - "`, zero-discount, UTC→`Europe/Rome` DST boundary, invalid input errors), and Hamilton cent-allocation invariants (`sum(allocated) == total_cents`).
- **Integration tests (`test_music_orders.py`):** In-memory SQLite + mocked `FireflyClient` covering `POST /music-orders` payload verification (exact split fields, `"Acquisto Traccia:"` / `"Acquisto Album:"`, `"Music"` category, `["DJ", "Track"]` tags), idempotent `POST /sync` (including `#3777`-style splits missing category and ignoring non-`DJ+Track` transactions), `firefly_backlog` exclusion, and `firefly_deletions` cascade.
- **Frontend tests:** `bun test` covering role badge/provider selection, Beatport/Traxsource bulk import visibility & form pre-fill behavior, proportional split distribution, and `bun --bun run build` type-checking.

### Boundaries
- **Always:** Run all backend and frontend verification commands before commits; validate `sum(track.amount_cents) == total_cents`; preserve existing Firefly historical transactions read-only during sync; update `CHANGELOG.md` under `## [Unreleased]` for user-facing changes.
- **Ask first:** Changing the Firefly III transaction schema (`group_title`, split prefix, tags, or category) away from existing DB conventions; adding new external dependencies; modifying existing `Receipt` / `Product` tables.
- **Never:** Create `Product` or `PriceRecord` rows for music tracks; mutate or delete historical music transactions on Firefly III; commit personal receipt files or `.env` secrets to Git; manually bump package versions.

--------------------------------------------------------------------------------

## 8. Success Criteria

1. An expense account can be classified as `Music Store` with provider `beatport | traxsource | qobuz | bandcamp` in `Accounts & Chains`, and its transactions no longer appear in the grocery `Firefly Backlog`.
2. In `Music Orders → New Order`, selecting **Qobuz** or **Bandcamp** displays the unified manual track-by-track entry form (without bulk parser UI), while selecting **Beatport** or **Traxsource** additionally shows the bulk receipt import panel (text paste + `.rtf`/`.txt`/`.eml` file upload) that populates the exact same editable form.
3. Parsing the anonymized Traxsource (14 tracks, `€24.38` total) and Beatport (26 tracks, `€47.52` total) golden receipts extracts 100% of tracks with exact cent-accurate EUR totals.
4. Submitting an order creates a single multi-split `withdrawal` in Firefly III matching existing conventions (`group_title`, `"Acquisto Traccia: "` / `"Acquisto Album: "`, `category: "Music"`, `tags: ["DJ", "Track"]`, EUR only) and stores the corresponding `MusicOrder` + `MusicOrderTrack` records.
5. Running historical sync imports existing `DJ` + `Track` orders idempotently without modifying Firefly III, skips non-track transactions, supports local `is_excluded` toggling, and respects Firefly deletion mirroring.
6. `python3 scripts/check_version_sync.py`, `uv run pytest`, `bun test`, and `bun --bun run build` all pass cleanly.

--------------------------------------------------------------------------------

## 9. Resolved Decisions

1. **Traxsource Track Naming:** Trailing `" - <Label>"` is stripped during bulk pre-fill to keep `<Artist> - <Title (Mix)>` (always editable in the form before submit).
2. **Single-Track vs. Multi-Track `group_title`:** Single-track orders (`len(tracks) == 1`) omit `group_title` (`null`) so Firefly III displays the split description directly (`"Acquisto Traccia: <name>"` / `"Acquisto Album: <name>"`); multi-track orders (`len(tracks) >= 2`) default to `group_title: "Acquisto tracce"`.
3. **Navbar Placement:** Dedicated top-level **`Music Orders`** tab in `Navbar.tsx`.

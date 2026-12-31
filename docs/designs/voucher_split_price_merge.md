# Spec Delta: Historical Meal-Voucher Split Merging & Price History Grouping — V1

**Status:** approved  
**Issue:** [#44](https://github.com/fabriziocacicia/my-firefly/issues/44)  
**Original Spec:** [`docs/designs/granular_firefly_split_reconciliation.md`](./granular_firefly_split_reconciliation.md) (§ *Catalog Price History & Split Editing* and *Tag Analytics*)

---

## Assumptions

Before proceeding to planning and implementation, this spec makes the following technical assumptions (confirmed with the user):

1. **Both halves belong to the same product in Price History:** By the time the user merges a meal-voucher split pair in a product's Price History modal, both `firefly_sync` splits (the voucher portion and the primary-account remainder portion) are already linked to that `product_id` and appear as separate `PriceRecord` entries.
2. **Capture `tx_time` from Firefly ISO dates on sync:** Currently `FireflySyncedSplit` stores only `tx_date: date` (`_parse_tx_date` truncates the time component of Firefly's ISO `date` string). Storing `tx_time: Optional[str]` (`"HH:MM:SS"`) on `FireflySyncedSplit` (populated from Firefly's ISO timestamps on sync) and exposing `recorded_time: Optional[str]` on `PriceRecordRead` allows exact `(recorded_date, recorded_time, firefly_account_id)` grouping and validation (with `(recorded_date, None, firefly_account_id)` matching cleanly if a synthetic test row omits time).
3. **Database schema migration required:** Adding `split_merge_group` table, `FireflySyncedSplit.merge_group_id`, `FireflySyncedSplit.tx_time`, and `PriceRecord.merged_into_group_id` requires an Alembic migration (`0014_split_merge_groups.py`) plus matching SQLite `auto_migrate_sqlite_columns` safety checks in `backend/app/core/database.py`.
4. **Combined quantity defaults to `1.0` for packaged items and `NULL` (`missing`) for `loose_weight`:** When merging 2+ `firefly_sync` `PriceRecord` rows into one logical purchase, `paid_price` becomes the exact cent-sum of the member splits, `regular_price` equals `paid_price` (unless discounted), and `quantity` resets to `1.0` for `packaged` products (or `None` / `missing` if `loose_weight`) so the user can adjust if needed via `SplitPriceEditor`.
5. **Reversible without data loss:** Member `PriceRecord` rows remain in the database marked with `merged_into_group_id` (hidden from Price History, Chart, Deal Analysis, Analytics unit prices, and Attention Queue while merged) so **Unmerge** cleanly deletes the canonical merged record + group and restores the exact original member rows.

---

## Objective

Allow the user to incrementally identify and manually merge historical Firefly III split entries (created when a single item crossed the meal-voucher boundary and was recorded across a voucher transaction and a primary-account remainder transaction) directly inside a product's **Price History & Deal Analysis** modal—making each merged pair count as **1 whole purchase** in Tag Analytics, Price History, Deal Scoring, and `ProductPriceChart`, while keeping the underlying transactions completely separate on Firefly III.

### User Stories & Acceptance Goals

- **Spot boundary splits effortlessly:** When opening a product's Price History (e.g., *Pasta*, where a single shopping trip had 10 packs and only 2 entries crossed the meal-voucher boundary at `€0.90` and `€0.60` instead of `€1.50`):
  - Transactions/trips (`recorded_date`, `recorded_time`, `firefly_account_id`) are ordered chronologically (newest first), and rows sharing the same trip are visually enclosed by a subtle, lightweight grouping border (when ≥ 2 rows belong to that trip).
  - Inside each multi-entry trip group, the individual splits are automatically sorted by **`paid_price` ascending**, so abnormally low boundary splits (`€0.20`, `€0.71` in a `€0.89` pack trip) always appear side-by-side at the top of the transaction box.
- **Merge manually ("a mano a mano"):**
  - I can select 2 or more unmerged `firefly_sync` rows for that product and click **Merge into 1 purchase**.
  - A single combined `PriceRecord` replaces the selected rows in Price History, `ProductPriceChart`, and Deal Quality Scoring (`paid_price = €1.50`, `normalized_unit_price` recomputed from the combined total).
  - In Tag Analytics (`GET /api/v1/analytics/tags`), the merged group contributes its full combined `amount_cents` (`€1.50`) and increments `purchase_count` / `total_purchases` by **1** instead of **2**.
- **Unmerge & durability:**
  - Any merged row clearly shows a subtle `Merged (N splits)` badge with its breakdown (e.g., `€0.90 + €0.60`) and an **Unmerge** button to restore the original separate rows.
  - Re-syncing Firefly (`POST /api/v1/firefly-sync/transactions`) or propagating product metadata (`propagate-firefly`) preserves merges while their members still exist. A [confirmed deletion](./firefly_deletion_mirroring.md#6-merges) dissolves the affected merge and restores the surviving members' original prices.

---

## Current Behavior

Per [`granular_firefly_split_reconciliation.md`](./granular_firefly_split_reconciliation.md):

1. **Historical splits are 1:1 with purchases:**
   - Each linked `FireflySyncedSplit` row in `backend/app/api/v1/analytics.py` (`GET /api/v1/analytics/tags`) unconditionally increments `count_by_pid[split.linked_product_id] += 1`, so an item split between a voucher transaction and a remainder transaction counts as 2 purchases.
   - Each linked `FireflySyncedSplit` row produces its own `PriceRecord` (`source_type="firefly_sync"`) via `_upsert_price_record_for_split_values` in `backend/app/services/firefly_sync_jobs.py`, polluting `GET /api/v1/prices/history/{product_id}`, `ProductPriceChart`, and `DealAnalysis` (`All-Time Low` and `Latest Paid`) with partial split prices.
2. **No time-of-purchase grouping or price sorting in `CatalogPage.tsx`:**
   - `_parse_tx_date` in `backend/app/api/v1/firefly_sync.py` discards the time portion of Firefly's `date` field.
   - `CatalogPage.tsx` renders `Recorded Prices` strictly in reverse order (`[...historyData.records].reverse()`) as flat cards with no trip boundary visual grouping and no sorting controls.
3. **Companion-created receipts are already unaffected:**
   - Receipts created in the companion app (`POST /api/v1/receipts/`) emit one `ReceiptItem` and one `PriceRecord` (`source_type="receipt"`) per line item, and `analytics.py` excludes both `Receipt.firefly_transaction_id` and `Receipt.firefly_voucher_transaction_id` from `FireflySyncedSplit` counting.

---

## New Behavior

### 1. Data Model & Migration (`0014_split_merge_groups.py`)

- **New table `SplitMergeGroup` (`split_merge_group`):**
  - `id: Optional[int]` (PK)
  - `product_id: int` (FK `product.id`, `ON DELETE CASCADE`, indexed)
  - `created_at: datetime` (UTC)
- **Extend `FireflySyncedSplit` (`backend/app/models/firefly_cache.py`):**
  - `tx_time: Optional[str] = Field(default=None)` (`"HH:MM:SS"` parsed from Firefly split `date` when present)
  - `merge_group_id: Optional[int] = Field(default=None, sa_column=sa.Column(sa.Integer(), sa.ForeignKey("split_merge_group.id", ondelete="SET NULL"), nullable=True, index=True))`
- **Extend `PriceRecord` (`backend/app/models/price.py`):**
  - `merged_into_group_id: Optional[int] = Field(default=None, sa_column=sa.Column(sa.Integer(), sa.ForeignKey("split_merge_group.id", ondelete="SET NULL"), nullable=True, index=True))` — set on hidden raw member `PriceRecord` rows while they belong to a merge group.
  - `merge_group_id: Optional[int] = Field(default=None, sa_column=sa.Column(sa.Integer(), sa.ForeignKey("split_merge_group.id", ondelete="CASCADE"), nullable=True, unique=True, index=True))` — set on the single canonical merged `PriceRecord` (`source_type="merged_firefly_sync"`, `transaction_journal_id=None`).
- **Extend `PriceRecordRead` (`backend/app/models/price.py`):**
  - `recorded_time: Optional[str] = None` (hydrated from `FireflySyncedSplit.tx_time` for `firefly_sync` / merged records, or `Receipt.purchase_time` for `receipt` records when matchable, else `None`)
  - `merge_group_id: Optional[int] = None`
  - `merged_split_count: int = 0`
  - `merged_part_prices: list[float] = []` (sorted or chronological constituent `paid_price` values, e.g., `[0.90, 0.60]`, for subtle UI breakdown)

### 2. Backend API & Sync/Analytics Invariants

- **Merge & Unmerge Endpoints (`backend/app/api/v1/prices.py`):**
  - `POST /api/v1/prices/merge` with `{ product_id: int, price_record_ids: list[int] }` → `PriceRecordRead`:
    - Validates `len(price_record_ids) >= 2` (unique IDs).
    - Validates all records exist, belong to `product_id`, have `source_type == "firefly_sync"`, `transaction_journal_id is not None`, `merged_into_group_id is None`, `merge_group_id is None`, and their underlying `FireflySyncedSplit` exists and is not ignored.
    - **Strict trip-match enforcement:** Validates that all selected splits share the exact same `recorded_date`, `tx_time` (`recorded_time`), and `firefly_account_id` (returning `422 Unprocessable Entity` if any date, time, or expense store differs).
    - Creates `SplitMergeGroup(product_id=product_id)`, links all underlying `FireflySyncedSplit.merge_group_id = group.id`, marks member `PriceRecord.merged_into_group_id = group.id`, and creates one canonical `PriceRecord` (`source_type="merged_firefly_sync"`, `merge_group_id=group.id`, `paid_price = round(sum(split.amount_cents) / 100, 2)`, `regular_price = paid_price`, `is_discount = False`, `recorded_date = earliest/member date`, `firefly_account_id = member firefly_account_id`, `quantity = 1.0` for `packaged` or `None` with `verification_status="missing"` for `loose_weight`, recomputing `normalized_unit_price`).
    - Returns serialized `PriceRecordRead` (with `merged_split_count`, `merged_part_prices`, `recorded_time`).
  - `DELETE /api/v1/prices/merge/{merge_group_id}` → `204 No Content`:
    - Clears `FireflySyncedSplit.merge_group_id = None` and `PriceRecord.merged_into_group_id = None` on all members, deletes the canonical merged `PriceRecord` and the `SplitMergeGroup`.
- **Price History (`GET /api/v1/prices/history/{product_id}`):**
  - Filters out hidden member records (`PriceRecord.merged_into_group_id.is_(None)`).
  - Hydrates `recorded_time`, `merged_split_count`, and `merged_part_prices` onto returned `PriceRecordRead` objects.
  - `DealAnalysis` and `records` naturally compute solely on unmerged + canonical merged records.
- **Tag Analytics (`GET /api/v1/analytics/tags` in `backend/app/api/v1/analytics.py`):**
  - Historical `FireflySyncedSplit` loop tracks `seen_merge_groups: set[int]`:
    - `spend_cents_by_pid[pid] += split.amount_cents` for every non-ignored split (preserving exact total spend).
    - If `split.merge_group_id is None`: `count_by_pid[pid] += 1`.
    - If `split.merge_group_id is not None`: increments `count_by_pid[pid] += 1` **only once** per distinct `merge_group_id`.
  - `PriceRecord` query filters `PriceRecord.merged_into_group_id.is_(None)` so only canonical merged unit prices feed `normalized_unit_price` metrics.
- **Attention Queue (`backend/app/services/firefly_backlog.py`):**
  - Excludes `PriceRecord.merged_into_group_id.is_(None)` so hidden raw split halves never surface in `Missing & To Review`.
- **Sync, Propagation, Unlink & Product Delete Safety:**
  - `POST /api/v1/firefly-sync/transactions` (`firefly_sync.py`): parses and upserts `tx_time` (`"HH:MM:SS"`) alongside `tx_date`. The cache upsert preserves `merge_group_id`. Full sync and refund-account history reads dissolve a merge only on confirmed member deletion.
  - `_upsert_price_record_for_split_values` (`firefly_sync_jobs.py`): if an existing member `PriceRecord` has `merged_into_group_id is not None`, updates the raw member's `paid_price` and recalculates the parent canonical `PriceRecord.paid_price` (and `normalized_unit_price` if verified) without unmerging or creating duplicate visible records.
  - `POST /api/v1/firefly-sync/backlog/unlink` and `ignore`: if any affected split has `merge_group_id`, dissolves that `SplitMergeGroup` cleanly before unlinking/ignoring (restoring non-unlinked sibling splits to standalone).
  - `DELETE /api/v1/products/{product_id}` (`products.py`): clears `FireflySyncedSplit.merge_group_id = None` before deleting `SplitMergeGroup` and `PriceRecord` rows.
  - `compute_affected_firefly_stats` & `_collect_and_enqueue_propagation_job` (`products.py`): continue reading all linked `FireflySyncedSplit` rows regardless of `merge_group_id`, so Firefly III rewrites still update both Firefly transactions.

### 3. Frontend UI/UX in Catalog Price History (`catalog/PriceHistoryModal.tsx`)

- **Chronological Trips + Intra-Trip Price Sorting (`priceHistoryGrouping.ts`):**
  - Trips (`(recorded_date, recorded_time ?? '', firefly_account_id)`) are always ordered chronologically (newest first) without global price-sort chips.
  - Whenever ≥ 2 entries belong to the same trip, they are enclosed in a subtle, lightweight container (`rounded-xl border border-slate-200/90 bg-slate-50/45 p-1.5 space-y-1.5`) with a quiet header strip (`MD Siculiana · 2026-11-25 · 7 entries · Same transaction`), and the individual splits inside that trip are sorted by **`paid_price` ascending** so boundary split halves (`€0.20` and `€0.71`) sit adjacent at the top of the box. Single isolated entries render cleanly without extra container chrome.
  - Clicking any point on `ProductPriceChart` (or its tooltip `Focus transaction` button) pins that trip in a dedicated **Focused from chart** box directly beneath the chart—keeping the chart in view while allowing immediate merge/unmerge/edit without scrolling—with a `Show in timeline ↓` link and `Close` control.
- **Manual Multi-Select, Merge & Unmerge:**
  - Mergeable rows (`source_type === 'firefly_sync'` and `merge_group_id == null`) render a compact selection checkbox on the left.
  - Once a first row is selected, only rows sharing its exact `(recorded_date, recorded_time, firefly_account_id)` remain selectable (mismatched rows are visibly disabled/muted with a tooltip explaining they belong to a different date, time, or store).
  - Selecting ≥ 1 rows reveals a floating action dock anchored at the bottom-right of the modal (`bg-slate-900 text-white` with `"{N} selected · €{sum}"`, emerald **`Merge as 1 purchase`** CTA enabled at `>= 2` rows, and `Clear` button), staying reachable regardless of modal scroll depth.
  - Merged canonical rows display a compact, subtle pill (`Merged · 2 splits: €0.90 + €0.60`) and an **`Unmerge`** button right alongside the row actions, refreshing the modal and catalog/analytics state after merge or unmerge.

---

## Tech Stack

- **Backend:** Python `>=3.13,<3.14`, FastAPI `>=0.115.0`, SQLModel `>=0.0.22`, Pydantic v2, SQLite + Alembic, `pytest` via `uv`.
- **Frontend:** TypeScript `^5.2.2`, React `^18.2.0`, Vite `^5.1.6`, Tailwind CSS `^3.4.1`, `lucide-react`, `bun` (`bun test`, `tsc && vite build`).

---

## Commands

```bash
# Backend full test suite
cd backend && uv run pytest

# Backend targeted tests
cd backend && uv run pytest tests/test_tag_analytics.py tests/test_firefly_backlog_sync.py tests/test_canonical_schema_migration.py

# Frontend unit tests
cd frontend && bun test

# Frontend typecheck & production build
cd frontend && bun --bun run build

# Local dev servers
cd backend && uv run uvicorn app.main:app --reload --port 8000
cd frontend && bun --bun run dev
```

---

## Project Structure

```
backend/
├── app/
│   ├── api/v1/
│   │   ├── analytics.py                 # Deduplicate purchase_count across SplitMergeGroup
│   │   ├── firefly_sync.py              # Parse & store tx_time; dissolve merge on unlink/ignore
│   │   ├── prices.py                    # POST /prices/merge, DELETE /prices/merge/{id}, history hydration
│   │   └── products.py                  # Clean merge_group_id on product delete
│   ├── core/database.py                 # SQLite auto_migrate_sqlite_columns safety parity
│   ├── models/
│   │   ├── firefly_cache.py             # FireflySyncedSplit.tx_time & merge_group_id
│   │   └── price.py                     # SplitMergeGroup, PriceRecord merge columns, PriceRecordRead fields
│   └── services/
│       ├── firefly_backlog.py           # Exclude merged member PriceRecords from Attention Queue
│       └── firefly_sync_jobs.py         # Preserve merges & recalculate canonical price on re-sync/link
├── migrations/versions/
│   └── 0014_split_merge_groups.py       # Schema migration for split_merge_group & columns
└── tests/
    ├── test_canonical_schema_migration.py
    ├── test_firefly_backlog_sync.py
    └── test_tag_analytics.py

frontend/
├── src/
│   ├── api/client.ts                    # api.prices.merge & api.prices.unmerge
│   ├── components/catalog/
│   │   ├── PriceHistoryModal.tsx        # Price History modal: trip grouping, chart focus box, merge/unmerge UI
│   │   ├── priceHistoryGrouping.ts      # Pure sorting, trip grouping, and highlight helpers
│   │   └── priceHistoryGrouping.test.ts # Unit tests for sorting, grouping, and selection totals
│   ├── components/charts/
│   │   ├── ProductPriceChart.tsx        # Per-store price chart with point-click focus
│   │   └── storeVisibilityUtils.ts      # Preserves hidden-store filters across history refreshes
│   ├── pages/CatalogPage.tsx            # Opens PriceHistoryModal and refreshes the catalog after merges
│   └── types/index.ts                   # PriceRecord merge & recorded_time fields
```

---

## Code Style

- **Backend:** Integer-cent arithmetic (`round(amount * 100)`) when summing split amounts to avoid floating-point drift; SQLModel explicit foreign-key columns with `ON DELETE` clauses matching existing models (`firefly_cache.py`, `price.py`); pure/focused endpoint helpers and explicit HTTP `400`/`404`/`409`/`422` validation errors.
  ```python
  total_cents = sum(split_by_jid[r.transaction_journal_id].amount_cents for r in members)
  combined_paid = round(total_cents / 100.0, 2)
  ```
- **Frontend:** Extract pure grouping/sorting logic into a tested `priceHistoryGrouping.ts` utility (mirroring `splitPriceUtils.ts` / `productUtils.ts`), keeping `PriceHistoryModal.tsx` concise and declarative with subtle Tailwind slate/indigo tokens (`border-slate-200/90`, `bg-slate-50/35`).

---

## Testing Strategy

- **Backend (`pytest`):**
  - Migration test (`test_canonical_schema_migration.py`): verifies `0014_split_merge_groups.py` upgrade/downgrade and SQLite `auto_migrate_sqlite_columns` parity.
  - Analytics & Price History integration tests (`test_tag_analytics.py`, `test_firefly_backlog_sync.py`):
    - Merging 2 (and >2) `firefly_sync` splits combines `paid_price` (`€0.90 + €0.60 = €1.50`), recomputes `normalized_unit_price`, reduces `total_purchases` / `purchase_count` from `2` to `1` while keeping `total_spend` unchanged, and hides member rows from `GET /prices/history/{product_id}` and `AttentionQueue`.
    - Unmerging restores the exact original member `PriceRecord`s and `purchase_count = 2`.
    - Re-running Firefly sync (`tx_time` backfill) and product propagation preserves merges and updates Firefly III for both underlying transactions.
    - Validation errors on non-`firefly_sync` records, already-merged records, `< 2` IDs, cross-product merges, or mismatched date/time/store.
- **Frontend (`bun test` + `bun --bun run build`):**
  - Unit tests (`priceHistoryGrouping.test.ts`) covering chronological trip-key grouping (with and without `recorded_time`), intra-trip `paid_price` ascending sorting, same-trip sibling merge eligibility, and combined merge preview sum.
  - Unit tests (`storeVisibilityUtils.test.ts`) covering `ProductPriceChart` store filters staying hidden when stores appear or disappear after a merge/edit refresh.
  - TypeScript + Vite production build passes with zero errors.

---

## Boundaries

- **Always:**
  - Keep Firefly III transactions untouched (never merge or delete splits on Firefly III when merging locally).
  - Run `uv run pytest`, `bun test`, and `bun --bun run build` before committing each step.
  - Keep changes scoped to product Price History, Tag Analytics, Sync/Backlog invariants, and Alembic migration `0014`.
- **Ask first:**
  - Adding new third-party dependencies (`pyproject.toml` / `package.json`).
  - Changing the behavior of native companion-app `Receipt` / `ReceiptItem` creation or push-to-Firefly flows.
- **Never:**
  - Auto-merge historical splits in batch without explicit user confirmation.
  - Drop or overwrite raw `FireflySyncedSplit` rows on merge.
  - Commit ephemeral scratchpads (`docs/intent/`, `tasks/`) or skip/weaken existing tests.

---

## Success Criteria

- [ ] `FireflySyncedSplit` captures `tx_time` (`"HH:MM:SS"`) on sync and `PriceRecordRead` exposes `recorded_time`, `merge_group_id`, `merged_split_count`, and `merged_part_prices`.
- [ ] In `CatalogPage` Price History, trips are ordered chronologically (newest first), ≥ 2 entries from the same trip (`date + time + store`) are enclosed by a subtle border, and splits within each trip are sorted by `paid_price` ascending so boundary halves sit adjacent.
- [ ] Selecting 2+ `firefly_sync` rows and clicking **Merge into 1 purchase** creates a canonical merged record with exact summed `paid_price`, updates `ProductPriceChart` and `DealAnalysis`, and reduces Tag Analytics `purchase_count` / `total_purchases` to `1` while keeping `total_spend` exact.
- [ ] Clicking **Unmerge** restores the original separate split rows and analytics count cleanly.
- [ ] Re-syncing Firefly, propagating tags/descriptions, unlinking, or deleting products preserves data integrity without duplicating merged rows or modifying Firefly III's split structure.
- [ ] All backend (`pytest`) and frontend (`bun test`, `bun --bun run build`) checks pass after the final edit.

---

## Out of Scope (Deferred)

- **Global Augmented Firefly Transactions Explorer Page:** A dedicated searchable view of all Firefly transactions augmented with companion app metadata (deferred to a future feature/issue).
- **Native Companion Receipt Changes:** Receipts created directly in the Receipt Workbench already generate 1 `ReceiptItem` and 1 `PriceRecord` per item; no changes needed.
- **Automated Bulk Historical Merge:** No background heuristic will automatically merge historical splits without explicit user selection in Price History.

---

## Open Questions

None — all assumptions and open questions were resolved during specification review:
1. Merging records across different dates, times, or stores is strictly rejected (`422`) on the backend and prevented via scoped selection in the UI.
2. No pre-existing local cache exists in development; `tx_time` is populated directly on Firefly sync.

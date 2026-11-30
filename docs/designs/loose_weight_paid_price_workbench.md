# Spec Delta: Loose-Weight Paid Price in Receipt Workbench — V1

**Status:** approved  
**Issue:** [#45](https://github.com/fabriziocacicia/my-firefly/issues/45)  
**Original Spec:** [`docs/designs/canonical_items_hierarchical_tags_and_firefly_sync.md`](./canonical_items_hierarchical_tags_and_firefly_sync.md) (§6.3 *Simplified Receipt Row*)

---

## Assumptions

Before proceeding to planning and implementation, this spec makes the following technical assumptions (please confirm or request changes):

1. **Line-level `regular_total_price` on `ReceiptItemCreate`:** When a `loose_weight` item is discounted (`Regular (€)` filled in), the frontend sends `regular_total_price` (line-level regular price for that weight) alongside `total_price`, and the backend converts `regular_total_price / quantity` into the per-unit `regular_price` / `normalized_regular_price` stored on `ReceiptItem` and `PriceRecord`. Existing callers sending `regular_price` as a unit rate remain untouched and backward compatible.
2. **No database schema migration needed:** `ReceiptItem` and `PriceRecord` already store `line_total`, `paid_price` (unit rate), `regular_price` (unit rate), `normalized_unit_price`, and `normalized_regular_price`; only the input contract (`ReceiptItemCreate` optional field) and frontend draft/UI state need updating.
3. **Passive unit-price display units:** When displaying the optional read-only unit rate for `loose_weight` items (`qty > 0` and `line_total > 0`), `g` and `kg` display as `€/kg`, `ml` and `l` display as `€/L`, and `pcs` displays as `€/pc` (matching `backend/app/services/pricing.py`).
4. **Legacy `localStorage` draft fallback:** Existing `loose_weight` items hydrated from `localStorage` without `total_price` fall back to `item.total_price ?? item.line_total` for editing so in-progress browser drafts remain valid.

---

## Objective

Make receipt entry and inline editing for `loose_weight` items in the **Receipt Workbench** (`TabularGridView` and `CardStreamView`) direct and unambiguous: the user always enters and edits **weight** and **actual line price paid (`€`)** (and optional **regular line price (`€`)** for discounts), without ever exposing or substituting the derived `€/kg` (or `€/L`) rate inside editable price fields.

### User Story & Acceptance Goal

- As a user entering a receipt (e.g., `0.928 kg` of *Banane Bio* at `€2.56` paid, optionally `€3.20` regular):
  - I select *Banane Bio*, type `0.928` in weight and `2.56` in price, and submit.
  - Both while typing and in the committed row/card, the editable price field shows `2.56` (never `2.7586`), `Line Total` is `€2.56`, and changing weight or price later does not overwrite the other field.
  - Optionally, a muted read-only hint (`€2.76/kg`) is shown for reference without altering any input value.
  - On save, the backend still derives and persists normalized `€/kg` / `€/L` metrics for price history and analytics, and sends `€2.56` as the Firefly split amount.

---

## Current Behavior

Per [`canonical_items_hierarchical_tags_and_firefly_sync.md`](./canonical_items_hierarchical_tags_and_firefly_sync.md) §6.3:

1. **Active insertion defaults to `Unit` mode (`TabularGridView.tsx`, `CardStreamView.tsx`):**
   - `priceMode` starts at `'unit'` even when a `loose_weight` product is selected, so typing `0.928` and `2.56` computes `line_total = 0.928 × 2.56 = €2.38` instead of `€2.56`.
2. **Committed rows display and edit `paid_price` (`€/kg`) instead of `total_price` (`TabularGridView.tsx`, `CardStreamView.tsx`):**
   - Even when the user switches to `Total` mode (`2.56`), `computePriceFromInput('total', '2.56', 0.928)` sets `paid_price = 2.7586` and `total_price = 2.56`.
   - `TabularGridView` renders `value={item.paid_price}` (`2.7586`) under column header `PRICE (€)`.
   - `CardStreamView` renders `0.928 × €2.76 • loose (kg)` in the register tape.
3. **Editing weight or price in `TabularGridView` clears `total_price` (`ReceiptWorkbenchContext.tsx`):**
   - `updateItem` clears `merged.total_price = undefined` whenever `quantity` or `paid_price` changes without `updates.total_price`, causing edits to `PRICE (€)` or `QTY / WEIGHT` to multiply `quantity × paid_price` (`0.928 × 2.56 = €2.38`).
4. **Discount baseline mismatch (`ReceiptWorkbenchPage.tsx`, `receipts.py`):**
   - `Regular (€)` is compared against unit `paid_price` (`€/kg`) on both frontend (`computed.paidPrice < parsedReg`) and backend (`eff_paid_price < effective_regular`), producing wrong discount flags and wrong `normalized_regular_price` when the user enters a line-level regular price (e.g. `2.56` vs `2.70` or `3.20`).

---

## New Behavior

### 1. Frontend Input & Editing (`TabularGridView`, `CardStreamView`, `ReceiptWorkbenchContext`, `productUtils`)

- **Packaged items (`sale_mode === 'packaged'` or unselected):** Unchanged — keeps the `Unit | Total` toggle (default `'unit'`), `paid_price` per pack, and `regular_price` per pack.
- **Loose-weight items (`sale_mode === 'loose_weight'`):**
  - **No `Unit | Total` toggle on active entry:** When a `loose_weight` product is selected in `TabularGridView` or `CardStreamView`, the `Unit | Total` toggle is hidden; price entry is always line-paid (`total`).
  - **Weight & Price independence:**
    - `Price (€)` captures and displays the line price paid (`total_price`, rounded to 2 decimals on commit, e.g. `2.56`), and `line_total` equals `total_price` (`€2.56`).
    - `TabularGridView` committed row `PRICE (€)` cell binds to `item.total_price ?? item.line_total` (not `item.paid_price`) and commits updates to `total_price` (updating derived `paid_price = round4(total / quantity)` in state only as internal metadata, never shown in the input).
    - Editing `quantity` (weight) on a `loose_weight` row in `ReceiptWorkbenchContext.updateItem` **preserves `total_price` and `line_total`** (it never clears `total_price` for `loose_weight` items).
  - **Line-level `Regular (€)` & `Sale` flag:**
    - `Regular (€)` captures and displays the regular line price for that weight (`regular_total_price` / `regular_price` stored at line level on the draft for `loose_weight`).
    - `is_discount` auto-detection compares line paid price vs line regular price (`paidTotal < regularTotal`).
  - **Passive read-only unit-rate hint:**
    - When `qty > 0` and `line_total > 0`, show a small muted read-only label (`€X.XX/kg`, `€X.XX/L`, or `€X.XX/pc`) in:
      - `TabularGridView`: right-aligned muted subtitle directly under the `LINE TOTAL` cell (`€2.56` with `€2.76/kg` below it) on both committed rows and the active entry row, keeping the `PRICE (€)` input cell uncluttered.
      - `CardStreamView`: in the active focus card header alongside the `Line: €2.56` pill (`€2.76/kg`), and in the register tape subtitle (`0.928 kg • €2.76/kg • Groceries` with **`€2.56`** on the right, replacing `0.928 × €2.76`).
    - This hint never mutates any input field.
  - **`CardStreamView` edit round-trip (`loadItemForEdit`):**
    - Loading a `loose_weight` item populates `qty = item.quantity`, `priceValue = String(item.total_price ?? item.line_total)`, and `regularPrice` with the line regular price, without exposing the `Unit | Total` toggle.

### 2. Backend Contract (`ReceiptItemCreate` & `POST /api/v1/receipts/`)

- Extend `ReceiptItemCreate` in `backend/app/models/receipt.py` with:
  - `regular_total_price: Optional[float] = Field(default=None, ge=0)` (included in `_validate_finite_item_float`).
- In `backend/app/api/v1/receipts.py`:
  - When `item.regular_total_price is not None`, resolve `effective_regular = round(item.regular_total_price / item.quantity, 4)` (mirroring `item.total_price` → `effective_paid_price`).
  - Otherwise preserve existing `item.regular_price` behavior.
  - `ReceiptWorkbenchPage.tsx` sends `total_price` and `regular_total_price` (and omits unit `paid_price` / `regular_price`) when the item is `loose_weight` (or whenever line-total mode was used).
- `PriceRecord.normalized_unit_price` and `PriceRecord.normalized_regular_price` continue to be computed via `normalize_unit_price(...)`, and Firefly III push continues to emit 1 split of `€2.56` (`line_total`) with weight context in `notes`.

---

## Tech Stack

- **Backend:** Python `>=3.13,<3.14`, FastAPI `>=0.115.0`, SQLModel `>=0.0.22`, Pydantic, SQLite + Alembic, `pytest` via `uv`.
- **Frontend:** TypeScript `^5.2.2`, React `^18.2.0`, Vite `^5.1.6`, Tailwind CSS `^3.4.1`, `bun` (`bun test`, `tsc && vite build`).

---

## Commands

```bash
# Backend tests
cd backend && uv run pytest

# Backend single test file
cd backend && uv run pytest tests/test_canonical_items_and_receipts.py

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
│   ├── api/v1/receipts.py               # Receipt creation, regular_total_price resolution, normalization
│   ├── models/receipt.py                # ReceiptItemCreate schema
│   └── services/pricing.py              # normalize_unit_price (€/kg, €/L, €/pc)
└── tests/
    ├── test_canonical_items_and_receipts.py
    └── test_receipt_workbench.py
frontend/
├── src/
│   ├── components/workbench/
│   │   ├── productUtils.ts              # Price calculation & passive unit-price formatting helpers
│   │   ├── productUtils.test.ts         # Unit tests for workbench helpers
│   │   ├── TabularGridView.tsx          # Spreadsheet receipt entry & inline row editing
│   │   └── CardStreamView.tsx           # Card-stream receipt entry & register tape
│   ├── context/
│   │   └── ReceiptWorkbenchContext.tsx  # Draft state, addItem / updateItem, localStorage autosave
│   ├── pages/
│   │   └── ReceiptWorkbenchPage.tsx     # Payload mapping for POST /api/v1/receipts/
│   └── types/
│       └── index.ts                     # DraftReceiptItem, ReceiptItemPayload
```

---

## Code Style

Pure pricing/formatting helpers live in `frontend/src/components/workbench/productUtils.ts` with explicit TypeScript types and unit tests in `productUtils.test.ts`:

```ts
export function formatPassiveUnitRate(
  lineTotal: number,
  quantity: number,
  unit: MeasureUnit
): string | null {
  if (!Number.isFinite(lineTotal) || !Number.isFinite(quantity) || lineTotal <= 0 || quantity <= 0) {
    return null;
  }
  if (unit === 'g' || unit === 'ml') {
    const baseUnit = unit === 'g' ? 'kg' : 'L';
    return `€${(lineTotal / (quantity / 1000)).toFixed(2)}/${baseUnit}`;
  }
  const label = unit === 'l' ? 'L' : unit === 'pcs' ? 'pc' : unit;
  return `€${(lineTotal / quantity).toFixed(2)}/${label}`;
}
```

- Keep React components focused: parameterize `loose_weight` vs `packaged` formatting/mode via shared helpers in `productUtils.ts` rather than duplicating math across `TabularGridView.tsx` and `CardStreamView.tsx`.
- Backend Pydantic validators use `math.isfinite` and `ge=0`/`gt=0` constraints on `ReceiptItemCreate`.

---

## Testing Strategy

- **Frontend unit tests (`bun test`):** Test helper functions in `productUtils.test.ts` (line-total vs unit computation, preserving `total_price` when weight updates, passive `€/kg` / `€/L` formatting for `kg`, `g`, `l`, `ml`, and discount comparison at line level) plus workbench draft state transitions if extracted to testable pure helpers.
- **Frontend typecheck & build (`bun --bun run build`):** Verify `tsc && vite build` passes with zero errors across `TabularGridView`, `CardStreamView`, `ReceiptWorkbenchContext`, `ReceiptWorkbenchPage`, and `types/index.ts`.
- **Backend tests (`uv run pytest`):** Add test coverage in `backend/tests/test_canonical_items_and_receipts.py` verifying `loose_weight` receipt creation with `total_price` + `regular_total_price` computes exact `line_total`, `is_discount`, `normalized_unit_price`, and `normalized_regular_price` (including cases where `regular_total_price` is slightly above `total_price` while `regular_total_price < total_price / quantity`, which previously failed!).
- **Manual UI verification (optional via browser/dev server):** Verify entering `0.928 kg` and `2.56` on a `loose_weight` product in both Table and Card views, editing weight and price inline, and verifying `Line Total` and passive `€/kg` hint.

---

## Boundaries

- **Always:**
  - Keep `packaged` item behavior (`Unit | Total` toggle, pack quantity × unit price) intact.
  - Run `uv run pytest`, `bun test`, and `bun --bun run build` before committing code changes.
  - Keep `ReceiptItemCreate` backward compatible for existing API consumers.
- **Ask first:**
  - Any database schema migration or change to existing `PriceRecord` rows.
  - Any change to `CatalogPage` "Record Price", `Analytics`, or Firefly III split payload structure.
  - Adding any new npm or Python dependencies.
- **Never:**
  - Overwrite or mutate the editable `Price (€)` or `Regular (€)` input values with derived `€/kg` or `€/L` rates for `loose_weight` items.
  - Commit directly to `main` or skip/relax existing tests.

---

## Success Criteria

1. Selecting a `loose_weight` item in `TabularGridView` or `CardStreamView` hides the `Unit | Total` toggle and accepts weight + line price paid directly (`0.928 kg`, `2.56` → `Line Total = €2.56`).
2. Committed `loose_weight` rows in `TabularGridView` display and edit `2.56` in `PRICE (€)` (never `2.7586`), and `CardStreamView` tape displays weight + paid line price (never `0.928 × €2.76`).
3. Editing weight (`0.928` → `1.000`) on a committed `loose_weight` row keeps `PRICE (€)` at `2.56` and `LINE TOTAL` at `€2.56`; editing `PRICE (€)` (`2.56` → `2.90`) keeps weight at `0.928` and sets `LINE TOTAL` to `€2.90`.
4. Passive read-only unit rate (e.g., `€2.76/kg` or `€2.76/L`) is visible for `loose_weight` rows when weight > 0 and price > 0, without changing editable field values.
5. Entering `Regular (€)` on a discounted `loose_weight` item (e.g. paid `2.56`, regular `3.20`) records `regular_total_price` as line-level, displays `3.20` in `REGULAR (€)`, flags `is_discount = true` when `2.56 < 3.20`, and persists accurate `normalized_unit_price` and `normalized_regular_price` in the backend.
6. All `uv run pytest`, `bun test`, and `bun --bun run build` checks pass.

---

## Out of Scope (Deferred)

- **Catalog "Record Price" modal (`CatalogPage.tsx`):** Excluded per user scope confirmation; remains unchanged.
- **Saved receipt editing / Backlog `SplitPriceEditor`:** Excluded; Backlog already has its own bidirectional `Quantity ↔ €/unit` editor.
- **Analytics & Firefly sync payload format:** Excluded; backend continues deriving `normalized_unit_price` and pushing single `loose_weight` split with `line_total`.

---

## Open Questions

None — resolved and approved:
1. Optional backward-compatible `regular_total_price` on `ReceiptItemCreate` approved for line-level `Regular (€)` on `loose_weight` items.
2. Passive unit-rate hint placement approved under `LINE TOTAL` in `TabularGridView` and in the header pill + tape subtitle in `CardStreamView`.

# Spec Delta: Maximum 8 Meal Vouchers per Purchase

**Status:** proposed  
**Issue:** [#174 — feat: max 8 vouchers per purchase](https://github.com/fabriziocacicia/my-firefly/issues/174)  
**Original Specs:**
- [`docs/designs/meal_voucher_asset_accounts.md`](./meal_voucher_asset_accounts.md) (§ 1 *Objective*, § 4 *Project Structure & Proposed Changes*, § 8 *Success Criteria*)
- [`docs/designs/mobile_and_desktop_ux_rethink.md`](./mobile_and_desktop_ux_rethink.md) (§ 4.7 *UX Surface Contracts — Al Volo*)

---

## Assumptions

Confirmed with the user before writing this spec:

1. **Fixed statutory constant (`8`):** Use a fixed constant `MAX_VOUCHERS_PER_PURCHASE = 8` (Italian statutory limit per purchase). No per-account configuration field or database migration is added.
2. **Applies to both Al Volo calculator modes:** Both **My vouchers** and **Generic vouchers** in `MealVoucherCalculator` enforce the cap. In **Generic vouchers**, the optional `Available vouchers` input continues to represent owned vouchers (which may exceed `8`), while spendable vouchers for a single purchase are capped at `min(8, available, floor(total / unitValue))`.
3. **Manual entry over `8` in Al Volo:** Entering a `Ticket Count` above `effectiveLimit` marks the input `aria-invalid="true"`, clamps the Split Preview to `min(8, available ?? Infinity)`, and displays a `role="alert"` message distinguishing availability from the statutory cap (`Only {limit} available. Preview limited to {limit}.` when `limit !== null && limit < 8`, otherwise `Maximum 8 vouchers per purchase. Preview limited to 8.`).
4. **Receipt Workbench save & push:** The 8-voucher cap applies both to local saves (`Save Receipt Locally` / `POST /api/v1/receipts/`, HTTP `422`) and to Firefly pushes (`Push to Firefly` / `POST /api/v1/receipts/{id}/push-to-firefly`, HTTP `422`).
5. **Historical receipt compatibility:** Reading existing SQLite receipts (`Receipt` / `ReceiptRead`) and resuming card-remainder-only recovery (`partial_voucher_only`) for an already-pushed voucher transaction remain intact if a legacy receipt had `> 8` vouchers.
6. **Documentation fold-back:** Once shipped, fold the updated contract into `docs/designs/meal_voucher_asset_accounts.md`, `docs/designs/mobile_and_desktop_ux_rethink.md`, `README.md`, and `CHANGELOG.md`, and update this delta's status to `implemented`.

---

## Objective

Enforce a strict maximum of **8 meal vouchers per purchase** consistently across every meal-voucher purchase calculation and submission path: the Al Volo **Buoni Pasto** checkout calculator, the Receipt Workbench frontend, the backend voucher math service, and the receipt creation/push APIs.

---

## Current Behavior

1. **Backend voucher math (`backend/app/services/vouchers.py`):**
   - `max_vouchers_for_total(total_amount, unit_value, usable_vouchers)` returns `min(usable_vouchers, total_cents // unit_cents)` with no per-purchase ceiling.
2. **Backend receipt validation (`backend/app/models/receipt.py`, `backend/app/api/v1/receipts.py`):**
   - `ReceiptCreate.voucher_count` validates only `ge=0` with no upper bound.
   - `_resolve_and_validate_voucher_terms` rejects negative `voucher_count` and `voucher_cents > total_cents`, but does not enforce a maximum of 8 vouchers per purchase.
   - `_validate_firefly_accounts` checks only `receipt.voucher_count > status.usable_vouchers` against the live Firefly balance.
3. **Frontend — Al Volo (`frontend/src/components/workflows/MealVoucherCalculator.tsx`):**
   - `computeMealVoucherSplit` computes `maxFitCount = Math.min(maxAllowed, Math.floor(totalCents / unitCents))` and clamps `voucherCents` only to `totalCents`.
   - The UI sets `overLimit` and shows an alert only when `parsedCount > limit` (availability), allowing counts `> 8` in both **My vouchers** and **Generic vouchers**.
4. **Frontend — Receipt Workbench (`frontend/src/context/ReceiptWorkbenchContext.tsx`, `frontend/src/components/workbench/WorkbenchHeader.tsx`, `frontend/src/pages/ReceiptWorkbenchPage.tsx`):**
   - `maxVouchers` is computed as `usableVouchers !== null ? Math.min(usableVouchers, maxByTotal) : maxByTotal`.
   - `canSaveLocally` checks `voucherCount <= maxByTotal` with no 8-voucher cap.
   - `WorkbenchHeader` labels the field `Voucher Count (0–{maxVouchers})`, sets `max={maxVouchers}`, shows `{usableVouchers} in Firefly · {maxByTotal} fit receipt`, and displays `Lower voucher count before pushing.` when `voucherLimitExceeded`.

*(The legacy standalone meal-voucher Firefly splitter on `WorkflowsPage` was already removed in #176; no other purchase-time meal-voucher calculators remain.)*

---

## New Behavior

### 1. Backend (`backend/app/services/vouchers.py`, `backend/app/models/receipt.py`, `backend/app/api/v1/receipts.py`)

- Export `MAX_VOUCHERS_PER_PURCHASE = 8` in `backend/app/services/vouchers.py`.
- Update `max_vouchers_for_total` to return `min(MAX_VOUCHERS_PER_PURCHASE, usable_vouchers, total_cents // unit_cents)` (still returning `0` when `total_cents <= 0`, `unit_cents <= 0`, or `usable_vouchers <= 0`).
- Add `le=MAX_VOUCHERS_PER_PURCHASE` to `ReceiptCreate.voucher_count` while keeping `ReceiptBase`, `Receipt`, and `ReceiptRead` uncapped so legacy database rows remain readable.
- Update `_resolve_and_validate_voucher_terms` to accept `enforce_purchase_cap: bool = True`. When `payment_mode == "split_vouchers"`, `enforce_purchase_cap` is `True`, and `voucher_count > MAX_VOUCHERS_PER_PURCHASE`, raise HTTP `422` with a clear detail message stating the maximum of 8 vouchers per purchase (e.g. `f"Cannot use more than {MAX_VOUCHERS_PER_PURCHASE} meal vouchers per purchase (got {voucher_count})"`).
- In `push_receipt_to_firefly`, compute `partial_voucher_only` before invoking `_resolve_and_validate_voucher_terms` (or pass `enforce_purchase_cap=not partial_voucher_only`) so card-remainder-only recovery for a legacy receipt whose voucher transaction was already pushed is not blocked by the cap.

### 2. Frontend — Shared Constant (`frontend/src/lib/voucherLimits.ts`)

- Define and export `MAX_VOUCHERS_PER_PURCHASE = 8` in `frontend/src/lib/voucherLimits.ts` so `MealVoucherCalculator`, `ReceiptWorkbenchContext`, and `WorkbenchHeader` share a single source of truth without cross-feature imports.

### 3. Frontend — Al Volo Calculator (`frontend/src/components/workflows/MealVoucherCalculator.tsx`)

- Update `computeMealVoucherSplit`:
  - Cap `maxFitCount` at `Math.min(MAX_VOUCHERS_PER_PURCHASE, maxAllowed, Math.floor(totalCents / unitCents))` when `unitCents > 0` (else `0`).
  - Clamp the effective `count` (used for `voucherCents` and returned as `count`) to `Math.min(MAX_VOUCHERS_PER_PURCHASE, count)` so `0 <= count <= 8`, `0 <= maxFitCount <= 8`, and `voucherAmount <= Math.min(total, 8 * singleValue)` always hold.
- In the component:
  - Compute `effectiveLimit = limit !== null ? Math.min(limit, MAX_VOUCHERS_PER_PURCHASE) : MAX_VOUCHERS_PER_PURCHASE`.
  - Compute `overLimit = parsedCount !== null && parsedCount > effectiveLimit`.
  - Pass `overLimit ? effectiveLimit : parsedCount ?? 0` into `computeMealVoucherSplit`.
  - When `overLimit && !availableInvalid`, render `role="alert"`:
    - If `limit !== null && limit < MAX_VOUCHERS_PER_PURCHASE`: `Only {limit} available. Preview limited to {limit}.`
    - Otherwise: `Maximum 8 vouchers per purchase. Preview limited to 8.`
  - Keep the `Max ({maxFitCount})` button capped at `<= 8` in both **My vouchers** and **Generic vouchers**.
  - Keep `Available vouchers (optional)` uncapped so users can still enter how many vouchers they own (e.g. `15`).

### 4. Frontend — Receipt Workbench (`frontend/src/context/ReceiptWorkbenchContext.tsx`, `frontend/src/components/workbench/WorkbenchHeader.tsx`, `frontend/src/pages/ReceiptWorkbenchPage.tsx`)

- In `ReceiptWorkbenchContext.tsx`:
  - Compute `maxByPurchaseCap = Math.min(MAX_VOUCHERS_PER_PURCHASE, maxByTotal)`.
  - Compute `maxVouchers = usableVouchers !== null ? Math.min(usableVouchers, maxByPurchaseCap) : maxByPurchaseCap`.
  - Update `canSaveLocally` to require `paymentMode !== 'split_vouchers' || voucherCount <= maxByPurchaseCap`.
  - Keep `voucherLimitExceeded = paymentMode === 'split_vouchers' && voucherCount > maxVouchers` and `canPushToFirefly` requiring `!voucherLimitExceeded`.
- In `WorkbenchHeader.tsx`:
  - Keep label `Voucher Count (0–{maxVouchers})` and input `max={maxVouchers}`.
  - Update helper text to include `max 8 per purchase` (e.g. `{usableVouchers} in Firefly · {maxByTotal} fit receipt · max 8 per purchase` when `usableVouchers !== null`, else `{maxByTotal} fit receipt · max 8 per purchase`).
  - Update the `voucherLimitExceeded` alert copy so it covers both saving and pushing (e.g. `Selected {voucherCount} vouchers exceeds the allowed maximum ({maxVouchers}). Lower voucher count before saving or pushing.`).
- `ReceiptWorkbenchPage.tsx` already blocks push and surfaces `Lower Voucher Count to ≤ ${maxVouchers}` from `maxVouchers` and `voucherLimitExceeded`.

### 5. Unaffected Surfaces (Explicitly Unchanged)

- Account balance `usable_vouchers` (`compute_voucher_balance_status`, Asset Accounts tab, and the Al Volo header `Buoni Pasto` badge).
- Meal voucher recharge deposits (`VoucherRechargeModal` and `POST /api/v1/asset-accounts/{id}/recharge`).
- Split partitioning math for existing receipts (`backend/app/services/receipt_splits.py` and `frontend/src/components/workbench/splitPreviewUtils.ts`).

---

## Success Criteria

- [ ] `MAX_VOUCHERS_PER_PURCHASE = 8` is exported in `backend/app/services/vouchers.py` and `frontend/src/lib/voucherLimits.ts`.
- [ ] `max_vouchers_for_total` never returns more than `8`, including in Hypothesis property tests (`backend/tests/test_vouchers_properties.py`) and unit tests (`backend/tests/test_asset_accounts.py`).
- [ ] `POST /api/v1/receipts/` returns HTTP `422` when `payment_mode == "split_vouchers"` and `voucher_count > 8` (`backend/tests/test_receipt_workbench.py`).
- [ ] `POST /api/v1/receipts/{id}/push-to-firefly` returns HTTP `422` for a stored receipt with `voucher_count > 8`, while `ReceiptRead` remains readable and `partial_voucher_only` card-remainder resume is not blocked.
- [ ] `computeMealVoucherSplit` clamps `count`, `maxFitCount`, and `voucherAmount` to at most `8` vouchers while preserving `voucherAmount + cardRemainder == total`, verified by unit and fast-check property tests (`frontend/src/components/workflows/MealVoucherCalculator.test.tsx`).
- [ ] Al Volo `MealVoucherCalculator` enforces the cap of `8` in both **My vouchers** and **Generic vouchers**, distinguishes availability vs. statutory-cap alerts, and leaves `Available vouchers (optional)` uncapped (`frontend/src/pages/AlVoloPage.test.tsx`).
- [ ] Receipt Workbench caps `maxVouchers` at `8`, disables local save and Firefly push if a draft/input exceeds `8` (or `maxVouchers`), shows `max 8 per purchase` in the helper text, and updates the exceeded alert copy (`frontend/src/components/workbench/WorkbenchHeader.test.tsx`).
- [ ] Account `usable_vouchers`, Al Volo's header `Buoni Pasto` badge, and meal-voucher recharge deposits remain uncapped (`> 8` still works).
- [ ] `python3 scripts/verify.py` passes cleanly.
- [ ] `docs/designs/meal_voucher_asset_accounts.md`, `docs/designs/mobile_and_desktop_ux_rethink.md`, `README.md`, and `CHANGELOG.md` are updated and this spec delta is marked `Status: implemented` before marking the PR ready.

---

## Out of Scope (Deferred)

- Per-account configurable voucher-per-purchase limit (not needed for the Italian statutory cap of 8).
- Capping owned `usable_vouchers` or the Al Volo header badge count.
- Capping employer voucher recharge deposits (`VoucherRechargeModal` / recharge API).
- Retroactively modifying historical receipts or Firefly III transactions with `> 8` vouchers.

---

## Boundaries

Deltas from [`docs/designs/meal_voucher_asset_accounts.md`](./meal_voucher_asset_accounts.md) (all other boundaries inherit):

- **Always:** Keep integer-cent arithmetic; enforce the 8-voucher cap consistently in pure helpers, UI, and API; keep Firefly III as the single source of truth for balances; run `python3 scripts/verify.py` before opening/updating the PR for review.
- **Ask first:** Before making the per-purchase limit configurable per account or changing the SQLite schema.
- **Never:** Cap owned `usable_vouchers` or recharge deposits at 8; break reading or card-remainder recovery of legacy receipts with `> 8` vouchers.

---

## Verification Commands

```bash
# Full local CI check (version sync, PR policy, backend & frontend suites)
python3 scripts/verify.py

# Backend tests only
cd backend && uv run pytest

# Frontend tests and production build
cd frontend && bun test && bun --bun run build
```

---

## Open Questions

None. All assumptions are confirmed; ready for user approval before Phase 2 (plan and task breakdown).

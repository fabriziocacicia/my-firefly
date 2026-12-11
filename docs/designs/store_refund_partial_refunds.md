# Spec Delta: Partial refunds and partial returns of kept purchases

**Status:** Implemented (2026-12-11). Approved 2026-12-09; amended during
planning the same day with the historical **None of these** answer (point 3) and
the moved-back historical split (resolved question 3); amended 2026-12-10 to
preserve receipt-line sale modes (resolved question 4)

**Issue:** [#53](https://github.com/fabriziocacicia/my-firefly/issues/53)  
**Extends:** [store refund accounts and kept purchases — V1](./store_refund_accounts.md),
promoting its deferred item “partial-amount refunds within an item”.

## Objective

Keep answering “What did I spend on items I kept?” when only part of an item's
money comes back, or only some units of a receipt line go back. Before this
feature, these cases were either not reflected or hid the whole line behind a
review case that could never be closed.

The user decides every case. For a money refund they also decide which price
the history keeps. A refund can be compensation for a defect, in which case the
checkout price is still the real shelf price. Or it can be a discount paid as a
refund, in which case the net price is the real price. No single rule fits both.

## How the user records it in Firefly III

- **Partial money refund:** edit the purchase and split the item's split in two
  within the same transaction. The kept part stays at the store; the refunded
  part goes to the store's confirmed refund account.
- **Partial quantity return** on a receipt line pushed by the companion: the line
  already has one split per unit
  ([`_expand_billable_split_units`](../../backend/app/services/receipt_splits.py)).
  The user redirects the returned units' splits to the refund account.
  Loose-weight lines have a single split, so they use the money refund instead.

## Baseline before this feature

Observed on `main` at `86e424f` (2026-12-09) with the real sync endpoint, a
mocked Firefly response and SQLite. Store and refund account were mapped.

| Scenario | Before the edit | After a full sync, before this feature |
|---|---|---|
| Historical purchase of EUR 10, linked to a product, split into EUR 7 kept + EUR 3 refunded. | Spend 10, 1 purchase, price 10. | Spend 7, 1 purchase. Price 10 if the link was made before the split, 7 if made after. No review case. |
| Receipt line, 1 unit, EUR 10, split into EUR 7 + EUR 3. | Spend 10, 1 purchase, price 10. | Spend 10, price 10. One `unmatched_receipt` case for the EUR 3 split, which offers no way to resolve it. |
| Receipt line, 2 units pushed as 2 splits of EUR 5, one split redirected. | Spend 10, 1 purchase, unit price 5. | Spend 0, 0 purchases, no price, including the kept unit. One `partial_receipt` case that waits for a second redirect that never comes. |

The third row followed the V1 rule in
[section 3](./store_refund_accounts.md#new-behavior): a line remained one review
case while any of its splits still had a different destination.

The underlying cause was that refund handling was all-or-nothing. Every read
path could only include or exclude a purchase (`is_excluded_purchase_split`,
`is_visible_purchase_price`); none could count a reduced amount. A historical
purchase's price observation is computed once, when the split is linked.

The approved design for partially deleted receipts in
[#64](./firefly_deletion_mirroring.md) reduces a receipt line by rewriting it.
That design is not built yet. It suits deletions, where Firefly says the
purchase never happened. It does not suit returns, which happened after
checkout. For full returns, V1 already keeps the receipt intact.

## New behavior

**1. Recognize two new review cases.**

- **`partial_refund` (money).** This case covers a new split that goes to a
  confirmed refund account. It is neither an original receipt split nor a
  previously linked purchase. It must sit in the same Firefly transaction as at
  least one purchase split that still goes to the mapped store. The candidates
  are:
  - For a receipt transaction: the lines whose remaining splits, plus the
    refunded split, add up to the amount the companion sent for that line.
  - For a historical transaction: every linked purchase split in that
    transaction that still goes to the store, is not ignored and is not part
    of a voucher/card merge.
  - With no candidate, nothing changes: a receipt split stays
    `unmatched_receipt` and a historical split raises no case, as before this
    feature.

  Receipt lines keep the product's sale mode at receipt creation. Both payment
  splitting and refund matching use that saved mode, not the current catalog
  mode. Changing a product from sold by weight to packaged (or back) must not
  change a saved receipt's split counts, cent allocation or refund candidates.

  In a historical transaction the companion cannot tell a partial refund from
  the full return of another item that was never linked. Both show as an
  unlinked split at the refund account next to a linked purchase. Receipts do
  not have this problem, because the amounts must add up.
- **`partial_return` (units).** This case covers a receipt line pushed with one
  split per unit, when every expected split is observed and some, but not all,
  go to the mapped refund account. Its single candidate is that line. While a
  split is missing or not yet synced, the line stays `partial_receipt`, as in V1.

**2. Nothing is applied automatically.** Until the user confirms, the candidates
involved are temporarily excluded from spending, counts and prices. This is the
same rule as every other unresolved V1 case. The case counts in the backlog's
receipt-review total. This intentionally replaces the earlier silent result for
the historical row above.

**3. Confirm in Firefly Backlog → Receipt reviews.**

- `partial_refund`: the user picks the item and the price basis, either the
  **checkout price** or the **net price**. Each option shows the unit price it
  would record. No candidate is preselected, as in V1.
  Receipt candidates show their line ID, original quantity and line total;
  historical candidates show their purchase journal ID and kept amount. The
  receipt selector never offers **None of these**.
- For a historical `partial_refund` only, the user can instead answer **None of
  these: it was a whole item returned**. The case closes, the candidates count
  as ordinary purchases again, and the split stays an excluded return.
- `partial_return`: the case shows **N of M units returned** with a single
  **Confirm returned units** button. There is no price choice, because the kept
  units keep their unit price. A failed save leaves the case visible for retry
  or refresh; a successful save reloads the queue and the catalog. Refreshing
  a stale case updates the count and the complete set of journals to confirm.

**4. Count the confirmed result consistently everywhere.** This applies to
spending, purchase counts, price history, charts, unit-price statistics and deal
comparisons:

- **Spending** is the kept amount: the item's amount minus the refunded money or
  the returned units. It counts in the original purchase period. A later
  reimbursement is still only a settlement, as in V1.
- **Purchase count** is unchanged, because the item is still kept.
- **Price:**
  - The checkout basis records the price before the refund: the kept plus the
    refunded amount, for the same quantity.
  - The net basis records the kept amount for the same quantity.
  - A partial return keeps the unit price.
  - With several refunds on one item, the price is the checkout price minus
    only the refunds confirmed as net.
  - The result is the same whether the product link was made before or after
    the split in Firefly.
- The receipt keeps showing what was bought at checkout: its lines, quantities
  and amounts are not changed, as for V1 full returns. Only spending and the
  item's price observation reflect the refund. The observation is adjusted
  when read; stored price records keep their values.

**5. Remember the decision.**

- It is stored locally for each refunded split and survives incremental and
  full syncs.
- If the refunded split goes back to the store, the decision stops applying and
  the item counts as an ordinary purchase again. Deleting it in Firefly is a
  partial deletion, handled by #64.
- If the remaining units of a partial return, or the rest of a partly refunded
  receipt line, are redirected too, the line becomes a V1 full return and the
  answered refund raises no new case.
- Repeating the active choice succeeds. A stale or competing choice is rejected
  with `409` and changes nothing; an unknown split gives `404`.
- Decisions are stored in a local table added by migration
  `0018_partial_refund_decision`; migration `0019_receipt_item_sale_mode` saves
  each receipt line's sale mode (resolved question 4). The endpoints are
  described below.

### Confirmation API

`PUT /api/v1/firefly-sync/backlog/refund-reviews/{journal_id}/partial-refund`
accepts exactly one of:

- `{"receipt_item_id": 123, "basis": "checkout"}` (or `"net"`) for a receipt line;
- `{"purchase_journal_id": 456, "basis": "checkout"}` (or `"net"`) for a historical purchase;
- `{"none_of_these": true}` for a historical purchase only.

Malformed or mixed answer shapes return `422`. A missing journal returns `404`.
The server checks current candidates under the sync lock and a database write
transaction: a stale candidate, a competing answer or the wrong kind of target
returns `409` without changing the saved decision. A new valid answer or an
identical active answer returns `204`.

Receipt confirmations store only the decision. Spending subtracts all active
refunded cents from the line total. The offered and recorded unit price is the
original line price minus the net-basis refunds divided by the original line
quantity; editing price metadata does not rewrite that quantity or price on the
receipt. Checkout previews already include any earlier net-basis deductions.
Regular prices follow the adjusted paid price except on discounted observations,
which retain their regular price.

When a confirmed refund returns to the store, its deduction stops applying.
Its saved line association remains evidence for any later refund of that line;
it is not a new deduction. Sequential refunds are supported when the first is
confirmed before the next arrives. Two different unconfirmed refunds arriving
together (EUR 10 split into EUR 6 + EUR 3 + EUR 1) remain unmatched.

For a `partial_return`, the case includes the receipt line, `returned_units`,
`total_units`, the sorted `journal_ids` of the returned units and their combined
amount. All original journals must be linked, observed in their payment groups
and still account for one whole split per unit. A missing journal or a unit
split between voucher and card is not enough evidence.

`PUT /api/v1/firefly-sync/backlog/refund-reviews/lines/{receipt_item_id}/partial-return`
accepts `{"journal_ids": [551, 553]}` with no price basis. Send the **entire
current set**, including previously confirmed units; order does not matter.
A confirmation or identical retry returns `204`; a stale or different set
returns `409`, an unknown line or journal `404`, and malformed input (including
empty or duplicate IDs) `422`. If more units are returned but some are kept,
the line is held out again until the enlarged set is confirmed. Spending deducts
the returned units' share of the line total, the same basis the line is counted
at, so each kept unit still counts at its unit price. A basket discount stays
outside per-product spending, as in V1, while the case shows the refunded amount
from Firefly. Once every unit is returned the full-return rule applies, with no
case to confirm.

## Success criteria

Each row is a backend or UI test with mocked Firefly responses and SQLite.

| Given / when | Expected result |
|---|---|
| Historical EUR 10 linked purchase; Firefly splits it into EUR 7 at the store + EUR 3 to the refund account; sync. | Pending: one `partial_refund` case listing that purchase. The purchase is excluded: spend 0, 0 purchases, no price. After confirming checkout: spend 7, 1 purchase, price 10. After confirming net, in a fresh scenario: spend 7, 1 purchase, price 7. The results are identical when the product link is made after the split. |
| Receipt line, 1 unit, EUR 10, plus an unrelated EUR 8 line on the same receipt; the EUR 10 split becomes EUR 7 + EUR 3 to the refund account. | Pending: one `partial_refund` case, not `unmatched_receipt`, listing the EUR 10 line. Spend 8. Checkout: spend 15, 2 purchases, price 10. Net: spend 15, price 7. The EUR 8 line is counted throughout. If the EUR 7 split is then redirected too: spend 8, 1 purchase, no case, as for a V1 full return. |
| Receipt line, 2 units, 2 splits of EUR 5; one split is redirected. | Pending: one `partial_return` case; the line is excluded. After confirming: spend 5, 1 purchase, unit price 5. If the second split is then redirected: spend 0, no price, no case, as for a V1 full return. |
| A confirmed case followed by another incremental sync and a full sync. | Nothing changes. Confirming the same choice again returns `204`. A stale or competing choice returns `409` without change. An unknown split returns `404`. |
| After confirmation, the refunded split is moved back to the store. | Receipt line: an ordinary EUR 10 purchase again, with no case. Historical purchase: no case; the kept EUR 7 split counts as before (spend 7, 1 purchase, its stored price) and the EUR 3 split is a new unlinked split in Unassociated, as for any new split. |
| Historical EUR 30 linked purchase and EUR 10 unlinked purchase in one transaction; the EUR 10 split is moved to the refund account; the user answers **None of these**. | Pending: one `partial_refund` case listing the EUR 30 purchase; spend 0. After the answer: spend 30, 1 purchase, price 30, no case. The answer survives syncs and is ignored once the split returns to the store. |
| EUR 10 item; two refunds of EUR 3 (checkout) and EUR 1 (net). | Spend 6, 1 purchase, price 9. |
| After saving a receipt, change a product's sale mode, including a different product from the partly refunded one. | Payment splits, refund candidates and pending exclusions stay the same. Quantities, prices and receipt amounts remain unchanged. |
| **Must not change:** every V1 acceptance row, which covers full returns, merged voucher/card items, ambiguous line choices, settlements and the mapping lifecycle. | Same results as before. Nothing is written to Firefly. Receipts and receipt lines are unchanged in count and value, including the partially refunded ones. Manual prices and the price observations of other purchases are unchanged. A refunded split with no candidate stays `unmatched_receipt`. |

## Boundaries

These are deltas from V1; everything else is inherited.

- **Always:** require the user's confirmation for every partial case, and show
  the price each basis would record before they choose.
- **Ask first (granted):** the new local table and migration for decisions, and
  the receipt-line sale-mode snapshot and migration approved on 2026-12-10.
  Any other schema change, and any Firefly write-back, still needs asking.
- **Never:** pick a candidate or a price basis on the user's behalf. Never infer
  a partial refund from the description alone, or from a transaction other than
  the purchase's own. Never rewrite a receipt or its lines because of a return;
  that is reserved for #64 deletions.

## Verification

From `backend`: `uv lock --check && uv run pytest`. The new cases extend
`tests/test_firefly_backlog_sync.py`, `tests/test_tag_analytics.py` and the
price history tests. Sale-mode regressions and migration preservation are covered
in `tests/test_receipt_workbench.py` and `tests/test_canonical_schema_migration.py`.
From `frontend`: `bun test && bun --bun run build`, with
tests alongside the Receipt reviews component. From the repository root:
`python3 scripts/check_version_sync.py`.

## Out of scope (deferred)

- **Partial refunds of a unit paid partly by voucher and partly by card**
  (`[Voucher]` / `[Card Remainder]` pairs). V1's `partial_merge` behavior is
  unchanged. This is rare and needs its own rules.
- **A refund recorded as a separate transaction or income** instead of a split.
  It is not evidence tied to the item, just as V1 settlements are not.
- **Following amount edits made in Firefly after a case is confirmed.** The
  same applies to #64, where amount edits are not followed after confirmation.
- **Changing or undoing a confirmed decision from the UI.** V1 line choices have
  no undo either; if needed, add both together.
- **Returning some units of a historical purchase** that has one split for
  several units. Record it as a money refund with the checkout basis; this keeps
  the unit price.
- **Store proposals for `Refund …` liabilities.** This is a separate #53 item.

## Resolved questions

1. **While waiting for confirmation**, the item is excluded from spending and
   prices (point 2), consistent with V1. Counting it at its full original amount
   until confirmed was rejected (decided 2026-12-09).
2. **A historical split that may be a full return of an unlinked item** gets the
   **None of these** answer (point 3). Limiting this round to receipts only was
   rejected (decided 2026-12-09, during planning).
3. **A historical refunded split moved back to the store** becomes an ordinary
   unlinked split. The user can link it and merge it with the kept split in
   Price History, or rejoin the two splits in Firefly. Re-attaching it to the
   purchase automatically was rejected, because nothing is applied without
   confirmation (decided 2026-12-09, during planning).
4. **A saved receipt must not follow later catalog sale-mode changes.** Save
   the mode on each receipt line at creation and use it for initial pushes,
   retries and refund matching. Recomputing from the live product can turn a
   money refund into a unit-return case or shift a cent onto another line.
   Existing lines are backfilled from their current product mode: the user
   confirmed that no earlier mode changes need recovering (2026-12-10).
   This backfill cannot reconstruct earlier catalog changes; installations
   with such changes need their original modes checked before upgrading.

# Spec Delta: Store refund accounts and kept purchases — V1

**Status:** Approved  
**Issue:** [#53](https://github.com/fabriziocacicia/my-firefly/issues/53)  
**Extends:** [split reconciliation and verified prices](./granular_firefly_split_reconciliation.md),
[receipt spending and price history](./receipt_workbench_and_price_analytics.md),
and [merged voucher purchases](./voucher_split_price_merge.md).

## Objective

Answer “What did I spend on items I kept?” The user records a return in Firefly III
by changing the destination of the item's split from the store to its refund
liability account. That edit, not the later reimbursement, removes the purchase
from the companion's spending and price history. Firefly remains the ledger;
the store, original receipt and movements remain traceable.

## Baseline before this feature

| Area | What the companion reads today |
|---|---|
| Accounts & Chains | The [account page](../../frontend/src/pages/AccountsAndChainsPage.tsx) loads expense, asset and revenue accounts, but offers no liability-to-store association. Store identity is a Firefly expense account, not its parent chain. |
| Transaction sync | [Transaction sync](../../backend/app/api/v1/firefly_sync.py) requests `withdrawal` in both modes. It upserts by journal ID, stores the destination in `firefly_expense_account_id`, and preserves an existing product link. The [split cache](../../backend/app/models/firefly_cache.py) does not store the source account ID. A returned withdrawal can therefore still look like a purchase; a movement not returned by the withdrawal query is not refreshed. Incremental sync reads from the high-watermark date minus seven days, not from the last modification time. |
| Catalog | [Price history](../../backend/app/api/v1/prices.py) reads local price records, hides merged members and computes deal analysis from the remaining rows. Changing a destination in Firefly does not itself withdraw an existing price observation. |
| Spending | [Tag analytics](../../backend/app/api/v1/analytics.py) counts local receipt lines and linked, non-ignored historical splits; it skips historical transactions already owned by a local receipt. Unit-price statistics read price records separately. Ignoring just the cached split cannot exclude a local receipt line or its price. |
| Receipt identity | [Receipt entry](../../backend/app/api/v1/receipts.py) creates a receipt line and a price observation per item. It saves Firefly transaction IDs on the receipt; sync can match a description to a product, not necessarily to one occurrence of that product. Two identical lines are not interchangeable for reconciliation. |

## New behavior

**1. Confirm which account represents a store's returns.** A *refund account*
is a companion role, not a Firefly account type: a Firefly liability becomes one
only when the user associates it with a store. The pairing is one-to-one. A
refund account serves exactly one store expense account, and a store has at most
one refund account; as the store is the expense account, each branch of a chain
has its own. No other liability is managed in V1.

In Accounts & Chains, the user selects a Firefly liability account and the actual
store expense account. The association uses Firefly IDs and survives renames. A
name such as `Refund Roma` may suggest a store but never activates a mapping. The
user can inspect, change or remove the association. A liability or store that
is already associated cannot enter a second association: the attempt, including
a change towards a store that has another refund account, is rejected and leaves
the existing pairs intact. Selectors therefore offer only liabilities and stores
that are not yet associated; an existing pair is changed or removed from its own
entry, and once removed, both accounts become selectable again. As a listing
convenience chosen by the user on 2026-12-02, the liability selector offers only
liabilities whose name starts with `Refund` (case-insensitive, leading spaces
ignored), so personal debts such as `IOU …` stay out of the list. The name only
narrows the list: the association still requires explicit confirmation, and an
existing pair keeps its label whatever the liability is called. Changes apply
to the available history, not just future purchases. Removing an association
restores ordinary treatment under existing rules; it does not un-ignore a
manually ignored split or undo a voucher merge.

The form may also show ranked store suggestions based on cached transaction and
receipt evidence, with a name-based fallback when there is no evidence. A
suggestion never creates a mapping on its own; the user must confirm it through
the existing association flow. See the [suggested store delta](./store_refund_account_proposals.md).

**2. Distinguish the two movements by direction.** Apply these rules once the
companion has observed the Firefly change, without waiting for the money to arrive:

| Movement | Treatment in the companion |
|---|---|
| Purchase split redirected **to** a confirmed refund account | Keep the original journal identity and the associated store. Exclude that purchase from spending, purchase counts, price history, charts, unit-price statistics and deal comparisons, including in the original purchase period. |
| Reimbursement **from** that account back to the payment account | Settlement only. Not income, a purchase, a price observation or negative spending in the reimbursement period. No pairing by amount or date is required. |
| Movement involving an unmapped liability | Preserve pre-feature behavior. A name, a balance of zero, or a matching amount is not evidence of a return. |

The same eligibility rule applies to existing records and newly synced ones, on
the server before aggregation. Returned and settlement splits must not appear
as purchases to link, price or verify in the backlog, or be reintroduced by a
product propagation job. This is separate from the user's manual **Ignore**
action. The original receipt, attachment, face total and Firefly balances are
not net-spend reports and must not be rewritten.

In the Firefly backlog this means: excluded splits are absent from the
Unassociated, Linked and Ignored tabs, their counts (`GET /api/v1/firefly-sync/backlog`
and `/status`; `total_cached_splits` stays the raw cache size), the drill-down
and the price-verification queue. `POST /api/v1/firefly-sync/backlog/link` rejects
the whole request with `409` and a text `detail` naming the excluded journals
before creating aliases or a rewrite job; eligible siblings remain linkable.
`POST /api/v1/firefly-sync/backlog/ignore` (ignoring or restoring) and
`/backlog/unlink` reject excluded journals the same way before changing anything,
so a stale backlog row cannot drop a product link, price, ignore state or voucher
merge that removing the mapping must restore.

Product propagation, tag-implication previews and batch syncs select targets
with the same rule. A queued link or propagation job re-checks it after reading
each Firefly transaction: a split that became a return is sent back unchanged
and dropped from the job's split total, and it is re-checked again before the
local cache and price history are updated, so a return confirmed mid-job is
never linked or priced. Other targets in the job continue normally.
`BacklogResponse.refund_review_count` counts merged purchases in `needs_review`,
partly redirected receipt lines and redirected receipt journals without a proven
line link that still require review, unconfirmed partial money refunds and unit
returns, and legacy prices whose owner cannot be distinguished. This count is
separate from the ordinary purchase queue. Removing the mapping restores
every row to its previous tab and state.

**Known V1 limit (accepted 2026-12-02):** reimbursements fetched by the history
read stay cached after their mapping is removed and appear under Unassociated,
although the withdrawal-only sync never listed them before. Spending and prices
are unchanged unless the user links one manually; **Ignore** clears it.

**3. Reconcile at purchase level, never at whole-receipt level.**

- For a historical linked split, identify the occurrence by its journal ID. For
  a companion receipt, apply the decision to the corresponding receipt line
  **and** its price observation; do not subtract a second time via the cache.
  Leave standalone manual prices and unrelated receipt lines untouched.
- During the existing user-initiated receipt push, send a different opaque
  `external_id` on each split. Firefly III 6.7.9 [accepts that field](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/app/Api/V1/Requests/Models/Transaction/StoreRequest.php)
  and [returns it alongside the journal ID](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/app/Transformers/TransactionGroupTransformer.php).
  Save unambiguous echoes with the payment leg that succeeded, even when the
  response order differs or two lines are identical. A partial push can retry
  the card without replacing the voucher's journals. Missing or conflicting
  echoes keep the group ID for review; they never justify matching by position.
  A redirected journal suspends its line and its price, not its siblings.
  Save the expected split count across both payment legs with the journal
  evidence: if a split was not echoed, has not been synced, or still has a
  different destination, the line remains one review case, not a confirmed return.
- A forced replacement or successful voucher rollback retires the old group.
  Migration `0017_retired_receipt_push` adds the local record of those IDs
  and the nullable expected split count, with no historical backfill. Even an
  old group without line links cannot reappear as an independent purchase or
  block full sync and account-history retries. A failed deletion does not retire it.
- A merged voucher/card purchase is one item. The user redirects **both**
  members on return. Once both moves are observed, neither the combined price
  nor either member counts. If only one member has arrived, mark the group
  for review and temporarily exclude the whole group; do not treat the
  remaining member as the price of an item. `GET /api/v1/prices/history/{product_id}`
  lists affected groups separately from price observations in `refund_merge_groups`.
  Each entry has a `merge_group_id` and a `status`: `needs_review` until every
  original member is observed going to the same mapped account, then `returned`.
  An outgoing reimbursement or a missing journal does not confirm a return.
- Where a legacy receipt has several plausible lines, show the refund split,
  store and candidate lines for manual selection. Until resolved, flag the case
  and temporarily exclude **only the candidates involved** from spending,
  counts and prices. After selection, exclude the chosen line and restore all
  other eligible candidates. Retain the choice across refreshes and syncs;
  never select the first matching description on the user's behalf.

### Refund review API

`GET /api/v1/firefly-sync/backlog/refund-reviews?limit=50&offset=0` returns
`{total, items}`. Receipt candidates give the local line ID, product, quantity,
line total and discount information. The cases differ in what can be confirmed:

- `ambiguous_receipt` identifies the journal, Firefly group, receipt and store,
  and offers candidate receipt lines. The user selects the returned line.
- `partial_refund` offers `candidates` for either receipt lines
  (`receipt_item_id`) or historical purchases (`purchase_journal_id`), with
  checkout and net unit-price previews. The user selects a candidate and a
  price basis. Only historical cases also offer **None of these: it was a whole
  item returned**.
- `partial_return` has a single receipt-line candidate and reports
  `returned_units`, `total_units` and the returned `journal_ids`. The user
  confirms the entire current journal set with **Confirm returned units**;
  there is no line selector or price-basis choice.
- `partial_receipt` and `partial_merge` await more evidence;
  `unmatched_receipt` means the cached split cannot be attributed;
  `unmatched_price` means the old price observations cannot be distinguished
  and are retained. These four kinds offer no line selector.

Partial cases count in `refund_review_count` like every other case. Their
confirmation endpoints, answer shapes and migrations are documented in
[partial refunds and partial returns](./store_refund_partial_refunds.md#confirmation-api).

In the catalog, **Firefly Backlog → Receipt reviews** opens the paginated queue
for all stores, independently of the ordinary backlog filters. No candidate is
preselected. Compare the receipt line IDs even when names and prices are
identical. Confirming a line refreshes the queue, backlog counts and catalog.
If the server rejects the choice, retry or refresh the reviews to see which
lines are still available.

For `ambiguous_receipt`, `PUT /api/v1/firefly-sync/backlog/refund-reviews/{journal_id}`
with `{"receipt_item_id": 42}` records a choice locally. The server checks the
current mapping, group and available lines in the same SQLite transaction as
the write. Repeating the same active choice returns `204`; a foreign line,
stale case or competing choice returns `409` without changing the first
choice. An unknown journal returns `404`. Sync never writes this choice back
to Firefly. This V1 line-selection endpoint needs no migration beyond
`0017_retired_receipt_push`; partial cases use the separate endpoints above.

For legacy matches, compare the payment splits that receipt entry would emit
with the observed group, purchase date, product evidence and amount in cents.
A settlement, a coincidentally similar purchase on another receipt, or the
order of identical splits is not evidence. When an old receipt price has no
line ID, use the number of economically identical observations only if their
store, day, notes, product and pricing data identify a single receipt and the
counts agree. This changes reporting, not the price records. If identical
unlinked prices could belong to different receipts, retain the prices and
report `unmatched_price` rather than hiding someone else's observation.

## Acceptance criteria

| Given / when | Expected result |
|---|---|
| Same single-unit product bought for EUR 8 and then EUR 5; the EUR 5 split is moved to a mapped account. | Before reimbursement: spend EUR 8, one purchase, one chart point; minimum, median and latest paid unit price all EUR 8. The EUR 5 row cannot influence deal analysis. If the EUR 8 purchase is also returned, history is empty, analysis is absent and spend/count are zero, not a zero-price observation. |
| A receipt has EUR 30 and EUR 10 lines. Only the EUR 10 line is returned in January; the store reimburses it in February. | January spend is EUR 30 and one purchase. February gains neither income nor a spending adjustment from the settlement. The archived EUR 40 receipt and unaffected line stay intact. Verify both imported and companion-origin purchases. |
| A candidate account is unconfirmed, then linked, renamed and unlinked. | No exclusions before confirmation. Existing returns for that ID are excluded immediately on confirmation against known history. Renaming does not change results. Unlinking restores the previous eligibility, counts and prices without duplicate rows. Another similarly named liability is unaffected. |
| Store S has refund account A and store T has refund account B. | Selectors for a new association or a change offer none of A, B, S or T. A direct request to link a new liability C to S, or to change A's store to T, is rejected; both pairs, exclusions, counts and prices are unchanged. After A is unlinked, A and S are offered again and C can be confirmed for S. |
| A EUR 2 + EUR 3 voucher/card group is returned. | Normally one EUR 5 purchase; with one redirected member observed, one review case and no contribution; with both redirected, a confirmed return with no contribution. No EUR 2 or EUR 3 price point appears. |
| Two identical EUR 5 lines in a legacy receipt could match one refund. A third, unrelated EUR 8 line exists. | Pending choice: EUR 8 and one purchase, with the ambiguity visible. After the user selects one EUR 5 line: EUR 13 and two purchases. A second sync preserves the selection and totals. |
| An old linked purchase is redirected outside the incremental date window, or its changed movement is no longer returned as a withdrawal. | A successful full reconciliation observes the changed split and corrects existing local spending and prices. Repeating it is idempotent. A failed or partial fetch is not evidence of a return and must not silently erase purchases. |
| **Live acceptance, Firefly III 6.7.9 (pending):** For a real return already recorded by the user, choose a purchase older than the companion's seven-day window with a known edit date and a confirmed store mapping. In Firefly, search `updated_at_on:YYYY-MM-DD` using the **edit date**. | The original transaction is discoverable despite its older purchase date. Verify the journal ID and the new destination; any unaffected sibling still targets its original account. With the new companion, one incremental sync (no full sync or reimbursement required) excludes just the returned item from the original period and price history. A second eligible sync does not change the result. Inspect existing data only; if no suitable return is available, leave this check pending. |

## Verification and boundaries

Extend the existing [backend tests](../../backend/tests) for sync, receipt
reconciliation, history and tag analytics with the examples above, using mocked
Firefly responses and SQLite. Add UI tests alongside the account and catalog
components for explicit confirmation and manual line selection. Backend suites
from `backend`: `uv run pytest tests/test_account_classification.py tests/test_firefly_backlog_sync.py tests/test_tag_analytics.py tests/test_receipt_workbench.py`.
Frontend from `frontend`: `bun test` and `bun run build`.

- **Always:** evaluate the same purchase consistently across all read paths,
  preserve journal/receipt identity, and make unresolved exclusions visible.
- **Ask first:** before introducing Firefly write-back or treating a new
  direction of movement as a refund. Storage and API design belong to planning.
- **Never:** classify by name alone, delete companion evidence (receipts, their
  lines, attachments and prices, manual prices), or remove unaffected lines
  merely because they share a transaction or product. Cached copies of Firefly
  journals follow Firefly, which is authoritative for them.
- **Deferred:** a general liabilities dashboard or other liability roles,
  several refund accounts per store or one shared by several stores, refund
  aging or settlement matching, tracking shelf prices for returned goods, and
  hiding cached reimbursements after their mapping is removed. None is needed
  to measure kept purchases. Partial-amount refunds within an item, deferred
  here at first, are implemented by
  [partial refunds and partial returns](./store_refund_partial_refunds.md).

**Sync decision (Firefly III 6.7.9):** Read all pages of a newly confirmed
[account's transactions](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/routes/api.php#L336)
for historical coverage. Subsequently discover edits with a global
[transaction search](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/routes/api.php#L742)
by [last modification date](https://docs.firefly-iii.org/references/firefly-iii/search/#date-and-time),
not by purchase date, current refund account or `withdrawal` type. The
[account-update path](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/app/Services/Internal/Update/JournalUpdateService.php#L466)
updates the journal timestamp. Overlap calendar days and only advance after
the entire read succeeds. This also discovers moves *away* from a mapped account.

The full sync seeds the cursor with its **start** time. It combines withdrawals
and complete mapped account histories and re-reads known journals missing from
those lists by group ID, except for receipt groups the companion has already
confirmed deleted. The account-history backfill re-reads them the same way. A
404 for the group, or a well-formed group without the journal, means the journal
was deleted in Firefly. In the same commit, the companion drops its copies: the
cached split (with its product link and ignore state), the price derived from it
and the receipt-line journal link. A deleted member dissolves its voucher/card merge;
survivors regain their individual prices. A pushed receipt is removed when all its
current groups are confirmed deleted. Partial receipt deletions are still pending
([#64](https://github.com/fabriziocacicia/my-firefly/issues/64)). Any other error or a malformed group
fails the read without changes. Incremental syncs do not detect deletions.
With a mapping and an older, pre-cursor cache, a full
sync is required once. Ordinary incrementals keep their purchase-date window
and cooldown. The additional search uses the earliest possible Firefly calendar
date at the last cursor instant (UTC−12), minus one day. This guarantees at least
one local calendar day of overlap without relying on the companion host's zone.
Pages are merged by journal ID, not group ID: the Firefly 6.7.9
[collector](https://github.com/firefly-iii/firefly-iii/blob/v6.7.9/app/Helpers/Collector/GroupCollector.php)
counts rows before grouping them for the API.

**Open product questions:** none for V1. The live acceptance above remains
outstanding; source inspection and mocked responses do not substitute for it.

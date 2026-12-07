# Spec Delta: Mirror Firefly deletions in receipts, prices and merges — V1

**Status:** Approved (amended 2026-12-04: orphan legacy prices, §5)  
**Issue:** [#64](https://github.com/fabriziocacicia/my-firefly/issues/64)  
**Extends:** [store refund accounts](./store_refund_accounts.md) (its sync decision and
its "Never" boundary), [merged voucher purchases](./voucher_split_price_merge.md) and
[receipt workbench](./receipt_workbench_and_price_analytics.md).

## Objective

Firefly III is the single source of truth. If Firefly no longer has something, the
companion must not have it either. When the user deletes a transaction or a split in
Firefly, a full sync removes everything the companion derived from it, as if it had
never existed. A partially deleted receipt becomes exactly what Firefly still has.

Done means: after a successful full sync, every pushed receipt (with its lines, prices
and attachments) and every merged purchase corresponds to journals Firefly still holds.
The lines a deletion touched carry the amounts Firefly holds for them.

## Current behavior (slice 1 done; slices 2–4 pending)

- A full sync ([`read_sync_journals`](../../backend/app/services/refund_accounts.py))
  and the refund-account history read
  ([`backfill_refund_account_history`](../../backend/app/services/refund_accounts.py))
  re-read by group ID every **cached** journal that is missing from their lists.
  - A 404, or a well-formed group without the journal, confirms the deletion.
  - A 404 also confirms every cached journal of that group, including journals outside
    the refund account that the history read does not re-read. Their unmerged copies
    are forgotten in the same commit.
  - Any other error, a malformed group, or a group with a different ID fails the read
    without changes.
  - Groups the companion retired itself are skipped. See the
    [sync decision](./store_refund_accounts.md#verification-and-boundaries).
  - A forced re-push records the retirement before deleting the group in Firefly, and
    mirroring never removes a receipt for a group the companion retired. A sync during
    the re-push, or after Firefly's answer was lost, keeps the receipt; retrying the
    re-push completes it.
- The full sync also re-reads current receipt groups absent from its lists, including
  groups never cached and both card/voucher IDs. Each group is re-read only once.
  History-read and incremental scopes are unchanged.
- [`forget_deleted_journals`](../../backend/app/services/firefly_deletions.py) removes three
  things: the cached split (unless it is merged), the sync price carrying that journal ID,
  and the receipt-line journal link.
- These are still left behind by the endpoints:
  - Receipts with only some of their groups deleted (a voucher/card receipt that lost
    one group). The receipt, its lines and prices stay, it still shows as **Synced**,
    and every full sync re-reads the deleted group.
  - Voucher/card merges with a deleted member. They keep counting, and every full sync
    re-reads the deleted member's group.
- The basic
  [`mirror_firefly_deletions`](../../backend/app/services/firefly_deletions.py) service
  stages a whole receipt's linked prices, links, attachment rows, lines and receipt for
  deletion only when every non-null current group is confirmed deleted, and returns the
  removed attachments' stored paths. The receipt's retired pushes go too, together with
  the unmerged cached copies of those groups and their prices and links, so they never
  become standalone purchases; a merged retired copy stays until slice 2 handles
  merges. Unlinked legacy receipt prices go only when every unpriced line of their
  cohort is removed and the counts match; otherwise each kept price logs a warning
  naming the cohort's price IDs. It also retains existing journal cleanup. Direct tests
  cover foreign keys, loaded ORM collections, rollback, idempotence, spending, price
  history and backlog, legacy cohorts within and across receipts, and preservation of
  manual prices, unrelated receipts and their retired pushes.
  Both the full sync and the history read call it in place of the journal cleanup,
  inside the same commit as the cache and its sync markers, then remove the files.
  Incremental syncs confirm no deletions, so they mirror nothing. Endpoint tests cover
  whole receipts with and without cached journals, both groups of a voucher/card
  receipt, retired pushes, both legacy-cohort outcomes and the resulting orphan case,
  a second sync that changes nothing, failed reads and commits that keep data and
  files, and a failed unlink that keeps the commit.
  Logs describe staged deletions, not commits.
- [`remove_unreferenced_attachment_files`](../../backend/app/services/firefly_deletions.py)
  runs after that commit, under SQLite's write lock (`BEGIN IMMEDIATE`). It unlinks only
  paths no attachment still references and that resolve inside `STORAGE_DIR`. A missing
  file is ignored; an unsafe path or a failed unlink logs a warning and keeps the commit.
  It refuses to run inside an open transaction. If the lock is busy, it keeps every file
  and logs a warning listing them.
- Attachment upload holds the same lock from a fresh receipt check through the
  attachment commit; reading, validation and conversion happen before. A busy lock
  returns `503` before anything is written. A receipt deleted meanwhile returns `404`
  without a file or row. Tests on two connections to a file database pause each side
  in both orders.
- Single-group reads return `None` only for an HTTP `404`. Invalid JSON or a response
  without an object-valued `data` fails the read instead of confirming a deletion.
- The group-ID check in `_refresh_missing_groups` is covered by the full-sync regression
  in [`test_firefly_backlog_sync.py`](../../backend/tests/test_firefly_backlog_sync.py).
  Removing the check makes the test fail; rejected responses preserve cached splits,
  prices, line-journal links and sync markers.
- Legacy data:
  - Receipts pushed before migration `0016` have no line-journal links.
  - Their prices have no `receipt_item_id`, because `0016` had no backfill.
  - A full sync with #62 has already removed the links of journals that were deleted
    earlier.

## New behavior

### 1. Detection

The triggers stay the same: full sync and refund-account history read. Incremental
syncs never mirror deletions (that is #66).

Besides cached journals, the full sync also re-reads by group ID:

- every group a receipt was pushed to (`firefly_transaction_id`,
  `firefly_voucher_transaction_id`) that is absent from its lists;
- the group of every linked journal (`receipt_item_journal`) absent from its lists.

The evidence rules do not change:

- Only a 404, or a well-formed group with the requested ID that lacks the journal,
  confirms a deletion.
- Anything else fails the whole read and changes nothing.

Everything a read mirrors is committed in the same transaction as today's journal
removals. Attachment files are the only exception (§2).

### 2. Whole receipt

A pushed receipt is deleted when either of these holds:

- every group it was pushed to is confirmed deleted;
- mirroring leaves it with no lines.

Deleting a receipt removes:

- its lines and their prices;
- its line-journal links;
- its attachments;
- its retired pushes, together with the cached copies of the retired groups (and the
  prices and links derived from them). Otherwise those copies would become standalone
  purchases.

Two special cases:

- **Legacy prices without `receipt_item_id`.** They are found with the #53 cohort rule
  (`_legacy_prices`). A cohort is the unpriced lines and unlinked receipt prices that share
  store, purchase day, receipt notes, product and pricing data (paid and regular price,
  discount flag, quantity, unit, package size). As many prices are deleted as lines were
  removed only when all of these hold:
  - the cohort has as many unlinked prices as unpriced lines;
  - all those lines belong to one receipt;
  - the prices are identical in every other field (normalized prices, status, discount
    type and note, journal and merge fields), so they are interchangeable.

  Otherwise none is deleted and a warning lists their IDs. In #53 this case opens an
  `unmatched_price` review, but here the line it would point to no longer exists.
  While that store, day and product have more unlinked prices than unpriced lines, the
  user decides in Receipt reviews (§5, orphan legacy prices).

  One exception: when **every** unpriced line of the cohort is removed and the cohort
  has as many unlinked prices as unpriced lines, all those prices are deleted, whatever
  their other fields. No surviving line can own them, so it does not matter which
  price belonged to which line. This is the usual case when a whole legacy receipt is
  deleted.
- **Attachment files.** Several attachments may share one `stored_path`.
  - A file is deleted after the commit, and only when no remaining attachment references
    that path.
  - If deleting a file fails, the failure is logged and does not undo the commit.
  - Uploads and file removal take SQLite's write lock, so a file cannot be removed
    while an upload of the same content is committing. An upload that cannot take the
    lock returns `503`; a removal that cannot take it keeps the files.

A receipt never pushed to Firefly (no group ID) is never touched.

### 3. Partial deletion

A pushed receipt that keeps at least one group loses exactly the deleted journals. Each
journal belongs to one line (§5). For each line:

| Line after the deletion | Result |
|---|---|
| No journal left | The line and its price are removed. |
| Packaged, some packs left | `quantity` = packs that still have at least one journal. `line_total` = sum of the current Firefly amounts of its surviving journals. `paid_price = round(line_total / quantity, 4)`. Regular price and discount flag are kept. The line's price gets the same quantity and paid price, and its normalized prices are recomputed. |
| Loose weight, or a unit that kept one half of its voucher/card split | `quantity` is unchanged. `line_total`, `paid_price` and the price follow the surviving amount. |
| Lost no journal | Unchanged, even if its Firefly amount was edited (deferred). |

For the receipt:

- `total_amount` = sum of the current Firefly amounts of all surviving journals.
- `basket_discount = Σ line_total − total_amount`, rounded to cents. Lines touched by the
  deletion now hold amounts after discount, so the discount left is the untouched lines'
  share. Cent allocation can leave a residue of €0.01 either way. It is kept as computed,
  so the identity always holds.
- **One group left:** the receipt becomes a single payment.
  - `payment_mode = single`.
  - `source_account_id` = the surviving group's source account in Firefly.
  - `firefly_transaction_id` = the surviving group.
  - `firefly_voucher_transaction_id` and `voucher_account_id` are cleared, and
    `voucher_count = 0`.

  This way a resumable "Partial" receipt can never be created for a part Firefly does
  not have.
- **Both groups left:** payment fields and voucher count are kept. Firefly stores no
  voucher count.
- Every surviving link of an affected line gets `expected_line_journals` = its number of
  surviving journals. A later return of what is left is then complete, not
  `partial_receipt`.

### 4. A lone voucher/card half (likely oversight)

Usually, when the user deletes one half of a unit that the push split into `[Voucher]`
and `[Card Remainder]`, they also move the whole price onto the other half in Firefly.
If the surviving half is worth **less** than the amount the push gave the whole unit,
the line's price is marked `needs_review`.

- The price shows in **Firefly Backlog → Needs review** (the existing attention queue).
  The user confirms it there with the existing action.
- While a receipt price is `needs_review`, every full sync realigns that line, its price,
  the receipt total and the discount to the current Firefly amount. Fixing the amount in
  Firefly is therefore enough.
- Confirming stops the realignment.
- Mirroring is the only writer that sets a receipt price to `needs_review`.

Packaged lines with several packs need extra care. When one journal of such a line is
deleted in the group where its boundary unit was split, the surviving amounts (matched
to the push layout by group and amount) decide whether a whole pack or a half was lost.
If they cannot decide, a whole pack is assumed lost and the price is marked
`needs_review`.

### 5. Attributing journals to lines, and Receipt reviews

**Which line a journal belongs to.**
- First, its link.
- Otherwise, the #53 legacy evidence: group, purchase date, store, product evidence and
  amount, checked against the push layout rebuilt from the receipt's fields before any
  mirroring. Only a unique match counts.

**How many journals a line expects.** The `expected_line_journals` of its links, or
otherwise its count in that push layout.

**When a receipt is mirrored.** Only once every surviving journal in its groups is
attributed. The journals a line is short of are then its deleted ones.

- When every survivor is attributed, the receipt is mirrored and links are stored for
  all survivors, so later syncs rely on links only.
- Receipts whose groups have every expected journal are not changed, and get no new
  links.
- A receipt with no links and no rebuildable layout mirrors only whole-group deletions.
  A partial one is logged.

**When a survivor cannot be attributed.** If a group has fewer journals than expected and
some survivor cannot be attributed uniquely, nothing changes. Instead, a `deleted_split`
case appears in **Firefly Backlog → Receipt reviews**. This is today's "Refund reviews",
relabeled in slice 1 because it no longer holds only refunds; the API path is unchanged.

The case shows:
- the store, date and receipt;
- the unattributed Firefly split: description, amount and group;
- the candidate lines: product, quantity, line total and discount, none preselected.

When the user picks a line, the link is saved with the existing
`PUT /api/v1/firefly-sync/backlog/refund-reviews/{journal_id}` semantics (`204`/`409`/`404`).
When the last survivor is attributed, the receipt is mirrored at once from the cached
copy the last sync read. The counts are re-checked first.

This also repairs receipts damaged by the #62 sync. Their survivors are linked, so at
the first full sync the lines that are short of links are reduced or removed
automatically.

**Orphan legacy prices.** When a store, purchase day and product have more unlinked
receipt prices than unpriced lines, some of those prices belong to no line. Mirroring
keeps them when it cannot tell which ones they are (§2), so the user decides.

This review groups more loosely than the §2 cohort: by store, day and product only.
Correcting a price (quantity, unit, discount, regular price or notes) changes its §2
pricing key but not its receipt line, and cannot change these three fields. With the
§2 key, a corrected price whose receipt still exists would look orphaned.

- One `orphan_price` case per such store, day and product appears in Receipt reviews and
  counts in the total shown in Firefly Backlog.
  - Like the other cases, it is computed on every read from all unlinked receipt prices.
  - Prices kept before this case shipped appear too.
  - So do groups that were already unbalanced before any deletion.
- The case shows:
  - the store, date and product;
  - the remaining unpriced lines of that product (receipt, line and paid price),
    possibly none;
  - its unlinked prices (ID, paid price, status and notes);
  - how many are orphaned: prices − lines.
- The user selects between one and that many prices; none is preselected.
  `POST /api/v1/firefly-sync/backlog/orphan-prices/delete` with
  `{"price_record_ids": [...]}` deletes them.
  - It runs under the same lock and `BEGIN IMMEDIATE` as the line choice.
  - It first re-checks that they are unlinked receipt prices of one store, day and
    product, and that the group still has at least that many more prices than lines.
  - Responses: `204` on success, `404` if a price does not exist, `409` otherwise. On
    `404` and `409` nothing is deleted.
- The case disappears once the group's prices no longer outnumber its lines. An orphaned
  price cannot be kept and dismissed: the case stays until it is deleted.
- Until then, the prices stay in price history and unit-price statistics. They do not
  add to spending or purchase counts: those follow the surviving receipt lines and
  imported purchases, not the retained price observations.
- Not covered: any other unpriced line of the same product, store and day hides an
  orphan. For example, the removed line had an identical surviving twin on a receipt
  never pushed. The counts then end up equal and only the warning records it.

### 6. Merges

A merged purchase with a confirmed-deleted member is dissolved entirely, however many
members it has, with the existing unmerge logic (`dissolve_merge_groups`).

- The surviving members become ordinary purchases with their own prices.
- The deleted member's split and price are then removed.
- Its group is not re-read again.

### 7. Logging

There is no schema change and no persistent audit trail. The log records:

- one `INFO` line per mirrored receipt: ID, store, date, lines removed or reduced, and
  the total before and after;
- one `INFO` line per dissolved merge;
- one `WARNING` line per legacy price that was kept. Orphaned ones also show in
  Receipt reviews (§5).

Today the backend configures no logging of its own. Its `INFO` lines are dropped, and
its warnings reach the container log as bare text (#68).

## Success criteria

Firefly amounts below come from the current push layout.

| Given / when | Expected result |
|---|---|
| The GET for a missing journal returns a group with a different ID. | The full sync fails as for a `5xx`, and nothing is removed. The test fails if the check is removed. |
| Receipt R: one group, two lines, one photo. Its group returns `404`, including when R's group was never cached. | R, its lines, prices, links, attachment row and file are gone. Spending and price history no longer include it. A second full sync does not re-read the group and changes nothing. |
| Two receipts' attachments share one stored file, and one receipt is deleted. | The file stays, and the other attachment still downloads. |
| Acqua ×3 (€1.50) + Pane (€2.00), basket discount €0.35, total €3.15. Splits: Acqua €0.46/€0.45/€0.45, Pane €1.79. One €0.45 Acqua split is deleted. | Acqua: 2 packs, line €0.91, paid €0.455, price quantity 2. Pane is unchanged at €2.00. Total €2.70, discount €0.21. |
| A €10 + B €5, discount €1.50, total €13.50. Splits €9.00 and €4.50. B's split is deleted. | B and its price are gone. A is unchanged at €10.00. Total €9.00, discount €1.00. |
| Pasta €2.53 + Olio €3.00, one €5.16 voucher, total €5.53. Voucher group: Pasta €2.53 and Olio `[Voucher]` €2.63. Card group: Olio `[Card Remainder]` €0.37. **(a)** The Olio voucher half is deleted and the card split is edited to €3.00. | Olio is €3.00 and its price stays `verified`. Total €5.53. Both groups, `split_vouchers` and 1 voucher are kept. The list shows **Synced**. |
| Same receipt. **(b)** The Olio voucher half is deleted and the card split stays €0.37. | Olio is €0.37 and its price is `needs_review` in the attention queue. Total €2.90. After the user edits the card split to €3.00, the next full sync gives Olio €3.00 and total €5.53, and the price stays `needs_review` until confirmed. After confirmation, amount edits are not followed. |
| Same receipt. **(c)** The card group is deleted. | Single payment from the voucher account, with `firefly_transaction_id` = the voucher group and voucher fields cleared. Olio is €2.63 and `needs_review`. Pasta is unchanged. Total €5.16. **Synced**, with no "Resume Card Sync". |
| Same receipt. **(d)** The voucher group is deleted. | Pasta is removed. Olio is €0.37 and `needs_review`. Single payment from the card account. Total €0.37. **(e)** If both groups are deleted, the whole receipt is removed. |
| After (b), the Olio journal is redirected to the store's refund account. | A complete return of the Olio line, not a `partial_receipt` case. |
| A €2.00 voucher split and a €3.00 card split are merged into €5.00, and the €3.00 journal is deleted. The same holds for a 3-member merge. | The merge is dissolved. €2.00 becomes an ordinary purchase with its own price. The €3.00 split, its price and the €5.00 canonical price are gone. The next full sync does not re-read the deleted group. |
| A pre-0016 receipt has Latte, Pane and Uova, no links, and prices without line IDs. The Latte split is deleted. | The survivors are attributed by product. Latte and its price are removed, and the total follows Firefly. The Pane and Uova journals are now linked. A second sync changes nothing. |
| Two pre-0016 receipts from the same store, day and notes each have one identical Latte line. Their unlinked prices differ only in status. **(a)** Both receipts' groups return `404`. **(b)** Only one does. | **(a)** Both receipts and both prices are gone, and no `orphan_price` case appears. **(b)** That receipt is gone, both prices stay, and a `WARNING` lists their IDs. An `orphan_price` case lists one line, both prices and one to delete, and counts in the Firefly Backlog total. Deleting either price removes it and the case, and the other price stays. Selecting both returns `409` and deletes nothing. |
| A pre-0016 receipt with one Latte line and two identical unlinked prices is deleted in Firefly. | The receipt is gone and both prices stay. The `orphan_price` case lists no lines and two to delete. Deleting both removes them and the case. |
| Between showing an `orphan_price` case and confirming, another request deletes one of its prices, so fewer prices are orphaned. The user then confirms the full count, or a price of another store, day or product. | `409`, and nothing is deleted. A price that no longer exists returns `404`. |
| A pre-0016 receipt with one line and its unlinked price still exists. The user corrects the price's quantity, unit, discount or notes. | No `orphan_price` case appears. |
| A pre-0016 receipt has Mela €1.00 and Mela €0.80 (on offer). One split is deleted and the other's amount is edited in Firefly. | Nothing changes, and one `deleted_split` case appears. After the user assigns the surviving split, the other Mela line is removed at once and the case disappears. |
| A post-0016 receipt whose deleted journal link was already removed by the #62 sync. | The first full sync reduces or removes the line automatically. |
| A network error, a `5xx` or a malformed group occurs on any new read. Or an incremental sync runs. | No receipt, line, price, attachment, link or merge changes. |
| Must **not** change: | Receipts never pushed. Receipts whose groups are complete (legacy receipts get no links). A refund redirect alone. Lines no deletion touched. Manual prices. No `orphan_price` case while a store, day and product have no more unlinked prices than unpriced lines, and linked, manual and sync prices are never offered or deleted by it. |
| Receipt R was re-pushed with force (retired group 400 is cached), then its current group is deleted. | R, its retired-push rows and the cached copies of group 400 are gone. Group 400 never appears as a standalone purchase. |
| A forced re-push of R deletes its group in Firefly, but the answer is lost (timeout, `502`), or a full sync runs before the answer arrives. | The full sync keeps R, its lines, prices, attachments and photo. Retrying the re-push completes it. |

## Boundaries (deltas from #53)

- **Supersedes** the #53 rule "Never delete companion evidence (receipts, their lines,
  attachments and prices, manual prices)". The new rule: a receipt, line, receipt price or
  attachment is removed only by mirroring a confirmed Firefly deletion. The one exception
  is an orphaned legacy price the user deletes in Receipt reviews (§5). Manual prices are
  never removed. A line is never removed or changed only because it shares a transaction
  or a product with a deleted one.
- **Always:**
  - commit one read in one transaction, and delete files only after the commit;
  - attribute journals to lines only on unique evidence or a user choice, and never
    preselect a candidate.
- **Ask first:**
  - a schema change (for example an audit table);
  - renaming the API endpoint;
  - any write to Firefly;
  - a mass-deletion guard.
- **Never:**
  - remove data on anything other than a confirmed deletion;
  - touch a receipt that was never pushed;
  - follow amount edits on lines no deletion touched.

## Commands

- Backend, from `backend`:
  - Targeted:
    `uv run pytest tests/test_refund_accounts.py tests/test_firefly_backlog_sync.py tests/test_receipt_workbench.py tests/test_tag_analytics.py`
  - Full (as in CI, on Linux): `uv run pytest`. Baseline on 2026-12-03: 163 passed.
  - On Windows, 19 tests already fail before this change: Alembic's configparser rejects
    the `%` in the URL-encoded temp DB path. Baseline on 2026-12-03: 19 failed / 144
    passed. Compare against it.
- Frontend, from `frontend`: `bun test` and `bun --bun run build`.

## Testing strategy

Tests use mocked Firefly responses and SQLite, as today.

- Each success criterion becomes a test.
- Update `test_full_sync_removes_copies_of_journals_deleted_in_firefly_but_fails_on_server_errors`,
  which today asserts that the receipt line, its price and merged member 1237 remain.
- The group-ID test must fail when the check is removed.
- UI tests:
  - the review queue: relabeled to Receipt reviews; rendering an `orphan_price` case,
    deleting the selected prices and showing a `409`; rendering and saving a
    `deleted_split` case;
  - the receipt list: never "Partial" after mirroring.

## Delivery order

Each slice ships with its tests and keeps the suite green.

1. The group-ID test, detection of receipt groups, and whole-receipt deletion
   (attachments, retired pushes, legacy prices). Also the `orphan_price` case in the
   review queue, relabeled to Receipt reviews (backend and UI), before the endpoints
   start mirroring.
2. Merge dissolution.
3. Partial deletion when every survivor is linked: packs, lines, totals, conversion to a
   single payment, the lone-half flag and realignment, and expected counts. This also
   repairs receipts damaged by the #62 sync.
4. Legacy attribution and the `deleted_split` case in Receipt reviews (backend and UI).

After shipping:
- fold the outcome into [store refund accounts](./store_refund_accounts.md) and the
  receipt specs;
- set this spec to `Status: Implemented`.

## Out of scope (deferred)

- When deletions are detected (#66). Deleted accounts, categories and tags (#67). Live
  reads (#63). Writing to Firefly.
- Following amount edits on lines no deletion touched: a new issue.
- Journals added in Firefly to a receipt's group.
- Re-pushing a mirrored receipt with force. It rebuilds Firefly from the receipt's
  fields, which may differ from the layout Firefly had.
- A persistent audit trail of removals.
- Restoring links from a backup taken before the #62 sync (no such backup exists).
- Configuring backend logging, so that `INFO` lines reach the container log with
  timestamp, level and logger name (#68).

## Open questions

None.

Resolved in review:
- A legacy cohort that fails the conditions in §2 keeps all its prices and logs a
  warning, unless every one of its unpriced lines is removed and the counts match; then
  all its unlinked prices are deleted. Deleting the closest match was rejected: it breaks
  the unique-evidence rule and could delete a surviving line's price.
- Kept legacy prices must be visible in the UI, not only in the log (2026-12-04). They
  show as a computed `orphan_price` case in Receipt reviews. Two alternatives were
  rejected:
  - a stored notice: it needs a schema change, and must ship before mirroring is
    enabled;
  - marking the prices `needs_review`: it overwrites their status, shows no reason,
    offers no deletion and clashes with the §4 realignment.
- The `orphan_price` case groups by store, day and product, not by the §2 cohort
  (2026-12-04, found while implementing it). A corrected legacy price leaves its §2
  cohort, because its line is not corrected with it. The case would then offer to delete
  a price whose receipt still exists. The cost of the looser grouping: any other unpriced
  line of the same product that day hides an orphan. Mirroring (§2) keeps the stricter
  cohort, because it deletes without asking.
- At Checkpoint C (2026-12-07), the user confirmed that retained orphan prices stay in
  price history and unit-price statistics, not spending. The earlier §5 wording
  incorrectly said "spending". With one surviving EUR 5 receipt and two legacy prices,
  deleting one orphan leaves spending at EUR 5 and one purchase while history drops
  from two prices to one. This clarifies the spec without changing analytics.
- Pre-publication review (2026-12-07): a forced re-push deleted its old group in Firefly
  before recording the retirement. A full sync in between, running concurrently or
  after a lost answer (timeout), took the 404 for the user's deletion and removed the
  whole receipt and its photo. This was reproduced, and it is a slice-1 regression. The
  re-push now records the retirement first, and mirroring ignores retired groups. If
  the Firefly delete fails, the record stays until a retry. Meanwhile the receipt keeps
  its link, the group's cached copies are not purchases, and a user deletion of that
  group is not mirrored. Holding the sync lock during the push was rejected: it does
  not cover the lost answer.
- A multi-pack line straddling the voucher boundary, when the amounts cannot tell a half
  from a whole pack: a whole pack is assumed lost and the price is flagged `needs_review`.
- The ±€0.01 basket-discount residue is kept as computed, so
  `total = Σ line_total − discount` always holds.
- The `deleted_split` choice asks which line a surviving split belongs to, not which
  lines no longer exist. The companion needs the surviving amounts per line, and links
  keep later syncs stable.

# Spec Delta: Suggested store for each refund account

**Status:** Implemented (2026-12-15). Approved 2026-12-14.
**Issue:** [#53](https://github.com/fabriziocacicia/my-firefly/issues/53)  
**Extends:** [store refund accounts and kept purchases — V1](./store_refund_accounts.md),
section 1 (“Confirm which account represents a store's returns”).

## Objective

Save the user from searching for the right store each time they associate a
`Refund …` liability. For every active, unassociated refund liability,
Accounts & Chains suggests the store it most likely belongs to, explains why,
and offers a one-click **Confirm**. A suggestion never associates anything by
itself: V1's rule that “a name may suggest a store but never activates a
mapping” still applies. This is the last feature item of #53.

## Current behavior

In **Accounts & Chains → Refund accounts**
([`RefundAccountsTab`](../../frontend/src/components/accounts/RefundAccountsTab.tsx)),
the **New association** form offers active, unassociated liabilities whose name
starts with `Refund` and active, unassociated stores. The user has to find the
store in a list of every expense account. Nothing uses the evidence the
companion already has: the cached Firefly splits, which keep each split's
group, destination and date, and the companion's own receipts.

## New behavior

### 1. Which liabilities and stores take part

- **Liabilities:** the ones the **New association** form offers today. They are
  active, unassociated, and their name starts with `Refund` (case-insensitive,
  leading spaces ignored).
- **Stores:** active store expense accounts that have no refund account yet.
  This keeps the 1:1 rule. A store that already has a refund account is never
  suggested, however strong the evidence.

### 2. Evidence first

A cached split whose **destination** is liability L is evidence for store S
when its Firefly group was not retired by a receipt push and either:

1. the group is the card or voucher group of a companion receipt for S, or
2. the other cached splits of the group all go to the same expense account, S.

A group whose other splits go to several stores, or to none, is not evidence. A
movement *from* the liability, such as a reimbursement, is not evidence. Each
group counts once per liability.

Candidates are the eligible stores with evidence. They are ranked by the number
of evidence groups, then by the latest evidence date, then by name.

### 3. Name as a fallback

The name is used **only when the liability has no evidence at all**. If its
evidence points only to ineligible stores, there is no suggestion; the name
does not override it.

- **Words** are runs of letters and digits, compared case-insensitively. The
  first word of the liability name is the `Refund…` word and is dropped. For
  example, `Refund - Esselunga Roma` gives `esselunga roma`. A name such as
  `Refund` or `RefundRoma` leaves no words and gets no suggestion.
- **A store matches** if every remaining word appears in its own name or in its
  chain's name.
- **Ranking:**
  1. the store's name has exactly those words;
  2. all the words are in the store's name;
  3. the words match only with help from the chain name.

  Ties go to the store with more cached purchases, then by name.

### 4. Ambiguity

At most **3** candidates are shown per liability, in rank order. If more match,
the server also reports how many were left out. The UI then says that other
stores also match and points to **New association**.

### 5. API

`GET /api/v1/accounts/refund-mappings/proposals` is read-only and computed on
every request. It needs no new table and writes nothing locally or to Firefly.

```json
[
  {
    "liability_account_id": 41,
    "candidates": [
      {"store_account_id": 7, "basis": "evidence", "evidence_count": 3, "latest_evidence_date": "2026-11-20"},
      {"store_account_id": 9, "basis": "evidence", "evidence_count": 1, "latest_evidence_date": "2026-10-02"}
    ],
    "more_candidates": 0
  }
]
```

- `basis` is `evidence` or `name`. For `name`, `evidence_count` is `0` and
  `latest_evidence_date` is `null`.
- Liabilities without a candidate are omitted.
- The response uses IDs only; the UI already holds the account names.
- An unreachable Firefly returns `502`, as the other account endpoints do.

### 6. UI

- A **Suggested associations** section appears above **New association**. It is
  hidden when the endpoint returns no suggestions and while a row's
  **Change store** or **Remove** is open.
- Each entry shows the liability and its candidates. Each candidate has:
  - the store and its chain;
  - the reason, either “3 returned purchases from transactions at this store,
    latest 20 Nov 2026” or “Name matches”;
  - a **Confirm** button whose accessible name includes both accounts.
- **Confirm** calls the existing `POST /refund-mappings`, so the validation,
  `409` conflicts, history backfill and error handling are unchanged.
- Suggestions are reloaded after every create, change or remove, and after a
  failed write.
- If the suggestions fail to load, the section shows the error and a **Retry**.
  The rest of the tab keeps working.

Suggestions reflect the local cache. A return recorded in Firefly after the
last sync shows up after the next one.

## Success criteria

| Given / when | Expected result |
|---|---|
| `Refund Roma` (unassociated) and a cached group with one split to it and one to `Esselunga Roma` #7 (unassociated). | One suggestion: `Esselunga Roma`, basis `evidence`, 1 purchase, with its date. No mapping exists; spending, prices and the backlog are unchanged. |
| The user clicks **Confirm** on that suggestion. | Same result as the manual form: a mapping exists, the history is read, and the V1 exclusions apply. The suggestion disappears and the association is listed. |
| `Refund Coop` has evidence for `Esselunga Roma`, and a store `Coop Milano` exists. | Only `Esselunga Roma` is suggested, because evidence wins over the name. |
| A whole single-item purchase at `Esselunga Roma`, not entered in the companion, is redirected to `Refund Esselunga Roma`. | No evidence, because the group has no other split. The name gives `Esselunga Roma` first, basis `name`. |
| A one-line companion receipt at store #7 is redirected to `Refund X`. | Evidence for #7 from the receipt, even though the group has no other split. |
| Evidence: 3 groups at S and 1 at T. | S first (3), then T (1). |
| 4 stores match by name. | The top 3 by the ranking above, and `more_candidates: 1`. |
| The best candidate already has a refund account. | It is never suggested. If it was the only evidence, the liability gets no suggestion. |
| An inactive liability, an associated one, or one not named `Refund…`. | No suggestion. |
| Two liabilities share a candidate; the user confirms one. | After the reload, the store is gone from the other liability's candidates. A stale **Confirm** gets `409` and both pairs stay as they were. |
| A group whose other splits go to two different stores. | Not evidence. |
| `Refund` alone, or a name that matches no store. | No suggestion; the manual form still offers the liability. |
| The suggestions request fails. | The section shows the error and **Retry**; **New association** and the confirmed list still work. |
| `GET …/proposals` is called. | No local row is written and no Firefly write request is sent. |

Must not change: the manual form, the confirmed-associations list, the
`/refund-mappings` endpoints and their errors, and every exclusion rule of V1
and of partial refunds.

## Verification

- **Backend**, from `backend`: a new `tests/test_refund_account_proposals.py`,
  with mocked Firefly accounts and SQLite. Run `uv run pytest` and
  `uv lock --check`.
- **Frontend**, from `frontend`: extend
  `src/components/accounts/RefundAccountsTab.test.tsx`. Run `bun test` and
  `bun --bun run build`.
- **Live check (optional):** after the deploy, the user opens Refund accounts
  and judges whether the suggestions for their real liabilities are plausible.

The V1 live acceptance on a real return
([acceptance table](./store_refund_accounts.md#acceptance-criteria)) is separate.
The user will run it and record the result on #53.

## Boundary deltas

- **Always:** suggest only to eligible liabilities and stores, and associate
  only through the existing create endpoint.
- **Ask first:** persisting anything about suggestions (for example
  dismissals), suggestions for liabilities not named `Refund…`, and Firefly
  write-back.
- **Never:** associate without an explicit **Confirm**, or let a suggestion
  change spending, prices, the backlog or reviews.

## Out of scope (deferred)

- **Permanently dismissing a suggestion.** It needs a new table and isn't
  needed while there are few liabilities.
- **Suggestions in Change store.** Changing a pair is rare and already
  deliberate.
- **Accent-insensitive or fuzzy name matching.** Evidence covers most cases.
- **Live Firefly search for evidence.** The cache is enough and keeps the
  request fast.
- **Confirming several suggestions at once.** Each association triggers its own
  history read.

## Open questions

None.

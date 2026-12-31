# Spec: Property-Based Testing for Pure Backend and Frontend Logic — V1

**Status:** Implemented (2026-12-25). Approved 2026-12-25.  
**Issue:** [#87](https://github.com/fabriziocacicia/my-firefly/issues/87)  
**Branch:** `test/property-based-testing`

## 1. Objective

- **Outcome:** Map all pure logic across backend (Python) and frontend (TypeScript), distinguishing with clear criteria where property-based testing (PBT) adds value versus where it does not, and implement full PBT coverage (`hypothesis` in Python, `fast-check` in TypeScript) across all high-value pure modules.
- **User:** Developer and user of `my-firefly`, to protect the app against unexpected edge cases and establish explicit criteria for future PBT adoption.
- **Why now:** Preventive hardening (no specific incident). Example-based tests only check pre-imagined scenarios, whereas distribution-based sampling verifies invariants across a much wider input space and shrinks counterexamples to minimal reproducing inputs.
- **Success:** Motivated audit map of all candidate modules (backend + frontend), complete PBT coverage on all high-value pure modules integrated into `pytest`, `bun test`, and `scripts/verify.py`, with all checks green.
- **Constraint:** This PR remains strictly `test(...)`. Any real production bugs uncovered or tightly coupled logic requiring refactoring are tracked and handled in separate issues/PRs. No artificial hard runtime cap as long as tests remain naturally fast on pure logic.
- **Out of scope:** Stateful/integrated tests on DB, API endpoints, or React components; refactoring coupled production code; direct bugfixes to discovered production bugs; statistical hypothesis testing (A/B tests / p-values).

---

## 2. Where Property-Based Testing Makes Sense vs. Where It Does Not

### High-Value Criteria (Use PBT)
1. **Conservation laws & integer-cent arithmetic:** Splits and allocations sum exactly to the target total in integer cents, remain strictly positive where required, respect weight monotonicity, and break ties deterministically.
2. **Round-trip, inverse & algebraic laws:** `format ↔ parse` pairs, unit normalization ↔ quantity inversion, calendar month-shift group laws (identity, inverse, additivity), and DAG closure idempotency / pruning equivalence.
3. **Graph, set & ordering invariants:** Cycle detection soundness, ancestor/descendant duality, partition conservation, deterministic ranking, and input-order/permutation invariance.
4. **Parsers & normalizers on arbitrary/untrusted input:** Crash-freedom (only documented domain errors raised), no lone UTF-16 surrogates, whitespace/case normalization idempotency, and synthetic receipt round-trips.
5. **Cross-stack parity contracts:** Algorithms intentionally mirrored between backend Python and frontend TypeScript (Hamilton cent allocation, tag DAG closure/pruning, receipt split/voucher boundary counts).

### Low-Value / Unsuitable Criteria (Keep Example-Based Tests)
1. **Thin CRUD, FastAPI routing, SQLAlchemy/SQLModel queries, external Firefly III HTTP calls:** Better verified with targeted integration tests using in-memory SQLite and HTTP fakes.
2. **Static lookup tables, UI metadata dictionaries, trivial 1-line formatting/accessors:** Sampling inputs adds complexity with negligible bug-finding power.
3. **Tautological properties:** Tests that merely re-implement the production formula on random inputs prove nothing.
4. **React component rendering & DOM event flows:** Already covered by Testing Library tests and `frontend/src/hooks/modalInvariants.test.ts`.
5. **Coupled domain logic interleaved with DB/Session/IO:** Requires a prerequisite refactor PR to extract pure cores before pure PBT applies.

---

## 3. Complete Repository Audit Map

### Backend High-Value Pure Candidates — Tier 1 (6 modules)

| # | Module | Target Functions | Key Invariants |
|---|---|---|---|
| 1 | `backend/app/services/shared_subscription_planner.py` | `compute_weighted_cents_shares`, `plan_mixed_payment`, `sanitize_tags`, `clean_optional_category`, `format_subscription_title` | Exact cent conservation across groups and per recipient; `>= 1` cent per positive-weight participant; brute-force subset-sum oracle for small `N <= 8` verifying `member_share_split` warning optimality (no whole-member subset exists when warning emitted); `bill_id` strictly on `is_self` splits; tag deduplication case-insensitively & idempotency; valid title formatting for months 1..12 and years 2000..2100. |
| 2 | `backend/app/services/receipt_splits.py` | `_allocate_weighted_cents`, `_expand_billable_split_units`, `_partition_split_units_for_vouchers`, `receipt_payment_parts` | Exact cent conservation (`sum(allocated) == target_cents`); every unit `>= 1` cent; largest-remainder weight monotonicity; voucher/card partition preserves total cents and unit order with at most 1 boundary-split unit; input-order invariance on `receipt.items` (sorted by `id`). |
| 3 | `backend/app/services/vouchers.py` | `to_cents`, `compute_voucher_balance_status`, `max_vouchers_for_total` | `to_cents` Decimal round-trip on finite cent values, negation symmetry (`to_cents(-x) == -to_cents(x)`), non-finite/invalid rejection; Euclidean division identity (`usable * unit + rem == balance`, `0 <= rem < unit` for positive `unit` and non-negative `balance`); `max_vouchers_for_total` bounds (`0 <= k <= usable`, `k * unit <= total`) and maximality (`k == usable` or `(k + 1) * unit > total`). |
| 4 | `backend/app/services/pricing.py` | `normalize_unit_price`, `compute_linked_initial_pricing`, `recompute_normalized_prices`, `compute_deal_analysis` | Metric unit equivalence (`kg ↔ 1000g`, `l ↔ 1000ml`); scaling invariance (`(k * price, k * qty) == (price, qty)` within rounding tolerance); price monotonicity & quantity anti-monotonicity; `compute_deal_analysis` discount bounds (`0 <= discount_pct <= 100`), rating monotonicity as `current_price` drops, history permutation invariance. |
| 5 | `backend/app/services/taxonomy.py` *(pure graph helpers only)* | `build_implication_map`, `get_descendant_tag_ids`, `would_create_cycle`, `expand_tag_ids`, `expand_tags_ordered`, `prune_redundant_ancestor_tag_ids` | Termination even on arbitrary cyclic graphs; closure reflexivity, monotonicity, and idempotency; ancestor/descendant duality (`p in expand({c}) ⇔ c in descendants(p)`); cycle detection soundness (`would_create_cycle(c, p)` iff adding edge creates a cycle); `expand(prune(S)) == expand(S)` on DAGs; duplicate-free ordered output with direct tags first. |
| 6 | `backend/app/services/music_parsers.py` | `allocate_cents_proportionally`, `rtf_to_text`, `parse_traxsource_receipt`, `parse_beatport_receipt`, `parse_music_receipt` | Hamilton cent conservation, weight monotonicity, zero-weight uniform fallback; `rtf_to_text` crash-freedom on arbitrary strings and zero lone UTF-16 surrogates; synthetic Traxsource/Beatport receipt round-trips preserving order ID, track count, and exact `total_cents == sum(track.amount_cents)`; fuzz crash-freedom raising only `MusicReceiptParseError`. |

### Backend & Scripts High-Value Pure Candidates — Tier 2 (8 modules)

| # | Module | Target Functions | Key Invariants |
|---|---|---|---|
| 7 | `backend/app/services/classification.py` | `normalize_business_types`, `get_company_business_types`, `resolve_account_classification` | Normalization idempotency, blank removal, zero case-insensitive duplicates; `inherited_business_types` and `business_types` are disjoint (case-insensitively) and `effective == inherited + local`. |
| 8 | `backend/app/services/firefly_transaction_utils.py` | `parse_id`, `parse_transaction_date`, `parse_transaction_time`, `parse_amount_cents`, `index_journals` | `parse_id` returns strictly positive `int` or `None`, rejects `bool` and non-ASCII digits; date/time round-trips; `parse_amount_cents` rejects non-finite/invalid inputs; `index_journals` merges multi-page groups without dropping sibling journals. |
| 9 | `backend/app/services/firefly_backlog.py` *(pure subset only)* | `chunked`, `parse_split_tags`, `resolve_hint`, `matches_category_filter` | Chunk concatenation equals input and each chunk respects `1 <= len(chunk) <= size`; `parse_split_tags` crash-freedom on arbitrary strings/JSON; strict `store > chain > global > canonical` precedence in `resolve_hint`; category filter semantics (`__uncategorized__`, exact match, empty). |
| 10 | `backend/app/services/refund_account_proposals.py` *(pure subset only)* | `_words`, `_rank_name_matches`, `_rank_evidence` | Eligibility filtering (only active, unmapped stores returned); deterministic tie-breaking; insertion-order invariance on input maps/dicts. |
| 11 | `backend/app/services/refund_eligibility.py` *(pure subset only)* | `refund_adjusted_price` | Does not mutate `PriceRecord`; proportional scaling of normalized prices when `paid_price > 0`; discount flag preserves `regular_price` while non-discount mirrors `paid_price`. |
| 12 | `backend/app/models/product.py` *(pure validators/formatters)* | `build_alias_scope_key`, `ProductCreate` packaging sync, `format_firefly_description` | Scope key precedence (`store > chain > global`); `ProductCreate` keeps `package_size ≈ pack_count * unit_size` for packaged items and resets loose-weight items to `(1, 1.0, 1.0)`; description formatting never emits empty double spaces or trailing whitespace. |
| 13 | `backend/app/services/people.py` *(pure subset only)* | `normalize_person_name`, `normalize_currency_code`, `extract_person_candidate_name` | Whitespace/case normalization idempotency; currency code uppercasing with `EUR` fallback; prefix stripping (`IOU`, `Margins`) and known trailing currency token stripping without returning blank strings. |
| 14 | `scripts/release_changelog.py` | `extract_unreleased_notes`, `promote_unreleased` | `promote_unreleased` preserves prefix and all prior release sections, leaves a fresh empty `## [Unreleased]`, and makes `extract_unreleased_notes` raise `ValueError` immediately afterward. |

### Frontend High-Value Pure Candidates — Tier 1 (6 modules)

| # | Module | Target Functions | Key Invariants |
|---|---|---|---|
| 1 | `frontend/src/components/workbench/splitPreviewUtils.ts` | `computeSplitPreview`, `buildDefaultGroupTitle`, `describeGroupTitleTargets` | Mirrors backend split/voucher boundary count invariants: `units <= voucherSplits + cardSplits <= units + 1`; `hasMultiSplitTx` is true iff any emitted transaction has `>= 2` splits; single mode sets `voucherSplits == 0 && cardSplits == 0`. |
| 2 | `frontend/src/components/workbench/productUtils.ts` | `expandTagIdsLocal`, `pruneRedundantAncestorTagIds`, `getImpliedParentSources`, `getEffectiveTagsForIds`, `computePriceFromInput`, `normalizeDraftItem`, `applyDraftItemUpdate`, `toReceiptItemPayload`, `computeDiscountFlag`, `formatPassiveUnitRate` | DAG closure/pruning parity with backend `taxonomy.py` (`expand(prune(S)) == expand(S)`, termination on cycles, disjoint direct vs. implied); price input round-trip sanity; loose-weight `total_price == line_total` normalization; `formatPassiveUnitRate` returns `null` for non-positive/non-finite inputs. |
| 3 | `frontend/src/components/music/musicOrderUtils.ts` | `allocateCents`, `parseEurToCents`, `formatPriceInput`, `formatEurCents`, `parseArtistTitleFromTrackName` | Hamilton cent conservation (`sum == totalCents`, parity with backend `allocate_cents_proportionally`), weight monotonicity, zero-weight uniform fallback; `parseEurToCents(formatPriceInput(c)) == c` for non-negative integer cents; comma/dot equivalence. |
| 4 | `frontend/src/components/catalog/splitPriceUtils.ts` | `computeNormalizedUnitPrice`, `computeQuantityFromUnitPrice`, `formatQuantityInput` | Approximate inverse round-trip between normalized unit price and quantity; `kg ↔ 1000g` and `l ↔ 1000ml` equivalence; price monotonicity; `formatQuantityInput` never returns `NaN`/`Infinity`. |
| 5 | `frontend/src/components/workflows/subscriptionUtils.ts` | `shiftBillingMonth`, `suggestBillingMonth`, `parseEuroInputToCents`, `formatCentsInput`, `buildPreviewRequest` | `shiftBillingMonth` group laws (`shift(m, y, 0) == (m, y)`, inverse `shift(shift(m, y, d), -d) == (m, y)`, additivity `d1 + d2`, `1 <= month <= 12`); `parseEuroInputToCents(formatCentsInput(c)) == c` for `c >= 0`; `buildPreviewRequest` guarantees mutual exclusivity of `payload` vs. `validationError`/`deferringAccountsLoad` and consistent payload fields. |
| 6 | `frontend/src/components/accounts/assetTypeUtils.ts` | `computeAssetBalanceSummary`, `formatAssetMoney`, `formatCents`, `normalizeAssetType` | Inactive-account invariance; permutation invariance on input accounts; fixed 5-type order in `categorized`; currency conservation per type and across `include_net_worth` grand totals; EUR-first ordering; `formatAssetMoney` never emits `NaN`, `Infinity`, or `-0.00`. |

### Frontend High-Value Pure Candidates — Tier 2 (4 modules)

| # | Module | Target Functions | Key Invariants |
|---|---|---|---|
| 7 | `frontend/src/components/catalog/priceHistoryGrouping.ts` | `groupPriceHistoryRecords`, `getRecordTripKey`, `isRecordMergeable`, `canSelectForMerge`, `computeSelectedMergeTotal` | Partition conservation (union of segment records equals input records with exact multiplicity); permutation invariance; newest-first trip order; ascending `paid_price` within multi-entry trips; merge selection consistency. |
| 8 | `frontend/src/hooks/syncJobVisibility.ts` | `isJobBannerVisible`, `getCompletedBannerExpiryMs`, `getNextBannerExpiryDelayMs`, `countUnacknowledgedErrors`, `hasDismissibleFinishedJobs` | Active jobs always visible; dismissed non-active jobs hidden; TTL monotonicity as `nowMs` increases; next-expiry delay `>= 0` and `null` iff no active un-dismissed completed job with valid timestamp. |
| 9 | `frontend/src/components/catalog/backlogProductSearch.ts` | `filterLinkModalProducts` | Subset of input, order preserved, token-order invariance, anti-monotonicity (adding query tokens never adds results), empty/whitespace query returns all products. |
| 10 | `frontend/src/components/charts/storeVisibilityUtils.ts` | `reconcileVisibleStoreIds` | Output is always a subset of `nextIds`, newly added IDs (in `nextIds \ knownIds`) are included when `knownIds !== null`, non-empty fallback to `nextIds` when intersection would become empty and `visibleIds` was non-empty. |

### Decoupled Post-V1 (Implemented)

- **`backend/app/services/receipt_refunds.py`** (`_payment_slots`, `_candidate_matches`, `_partial_refunds`, `_legacy_price_cohorts`): Pure calculation cores (`compute_payment_slots`, `match_candidate_splits`, `resolve_partial_refunds`, `group_legacy_price_cohorts`, `is_cohort_interchangeable`) extracted into `backend/app/services/receipt_refunds_core.py` and covered in `backend/tests/test_receipt_refunds_properties.py` in [#149](https://github.com/fabriziocacicia/my-firefly/issues/149).

### Coupled / Mixed-IO Modules (Deferred — Tracked for Future Refactor PRs)

- **`backend/app/services/shared_subscriptions.py`**, **`firefly_backlog.py`** (DB query functions), **`refund_accounts.py`**, **`firefly_deletions.py`**, **`firefly_sync_jobs.py`**, **`music_orders.py`**, **`people.py`** (DB/HTTP functions), **`firefly.py`**: Heavily coupled to DB sessions, background tasks, or Firefly III HTTP calls.

### Low-Value / Unsuitable Modules (Out of Scope — Keep Example-Based Tests)

- `backend/app/api/v1/*.py`, `backend/app/core/*`, `scripts/verify.py`, `scripts/check_version_sync.py`, `scripts/refresh_dev_from_prod.py`.
- `frontend/src/api/client.ts`, `frontend/src/**/*.tsx`, `frontend/src/hooks/use*.ts`, `frontend/src/components/accounts/roleUtils.ts`, `frontend/src/components/accounts/personUtils.ts`, `frontend/src/version.ts`.

---

## 4. Tech Stack & Setup

- **Backend:** Add `hypothesis` to `[dependency-groups] dev` in `backend/pyproject.toml`; regenerate `backend/uv.lock` via `uv lock`; add `.hypothesis/` to `.gitignore`.
- **Frontend:** Add `fast-check` to `devDependencies` in `frontend/package.json`; regenerate `frontend/bun.lock` via `bun add -d fast-check`.

No changes to production dependencies or runtime code.

---

## 5. Commands

```bash
# Full local CI check (version sync, lockfiles, pytest, bun test, Vite build)
python3 scripts/verify.py

# Backend full suite / property tests only
uv run --directory backend --locked pytest
uv run --directory backend --locked pytest -k properties

# Frontend full suite / property tests only
bun test --cwd frontend
bun test --cwd frontend properties

# Frontend typecheck & production build
bun run --cwd frontend --bun build
```

---

## 6. Project Structure & Naming Conventions

- **Backend property tests:** `backend/tests/test_<domain>_properties.py` (separate from example-based test files for clarity and easy selective execution via `pytest -k properties`).
- **Frontend property tests:** Colocated `<module>.properties.test.ts` beside `<module>.ts` (matching existing `<module>.test.ts` colocation in `frontend/src/`).

```text
backend/tests/
  test_shared_subscription_planner_properties.py
  test_receipt_splits_properties.py
  test_receipt_refunds_properties.py
  test_vouchers_properties.py
  test_pricing_properties.py
  test_taxonomy_properties.py
  test_music_parsers_properties.py
  test_classification_properties.py
  test_firefly_transaction_utils_properties.py
  test_backlog_pure_properties.py
  test_refund_proposals_and_eligibility_properties.py
  test_product_model_properties.py
  test_people_pure_properties.py
  test_release_changelog_properties.py

frontend/src/
  components/workbench/splitPreviewUtils.properties.test.ts
  components/workbench/productUtils.properties.test.ts
  components/music/musicOrderUtils.properties.test.ts
  components/catalog/splitPriceUtils.properties.test.ts
  components/workflows/subscriptionUtils.properties.test.ts
  components/accounts/assetTypeUtils.properties.test.ts
  components/catalog/priceHistoryGrouping.properties.test.ts
  hooks/syncJobVisibility.properties.test.ts
  components/catalog/backlogProductSearch.properties.test.ts
  components/charts/storeVisibilityUtils.properties.test.ts
```

---

## 7. Code Style

### Python (`hypothesis` + `pytest`)

```python
from hypothesis import given, strategies as st

from app.services.vouchers import compute_voucher_balance_status


@given(
    balance_cents=st.integers(min_value=0, max_value=10_000_000),
    unit_cents=st.integers(min_value=1, max_value=100_000),
)
def test_voucher_balance_satisfies_euclidean_division(
    balance_cents: int, unit_cents: int
) -> None:
    status = compute_voucher_balance_status(
        balance=f"{balance_cents / 100:.2f}",
        unit_value=f"{unit_cents / 100:.2f}",
    )
    assert status.usable_vouchers * unit_cents + status.remainder_cents == balance_cents
    assert 0 <= status.remainder_cents < unit_cents
    assert status.is_exact_multiple == (status.remainder_cents == 0)
```

### TypeScript (`fast-check` + `bun:test`)

```ts
import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { shiftBillingMonth } from './subscriptionUtils';

describe('shiftBillingMonth properties', () => {
  test('is invertible and keeps month in 1..12', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 2000, max: 2100 }),
        fc.integer({ min: -240, max: 240 }),
        (month, year, delta) => {
          const shifted = shiftBillingMonth(month, year, delta);
          expect(shifted.month).toBeGreaterThanOrEqual(1);
          expect(shifted.month).toBeLessThanOrEqual(12);
          expect(shiftBillingMonth(shifted.month, shifted.year, -delta)).toEqual({
            month,
            year,
          });
        }
      )
    );
  });
});
```

---

## 8. Testing Strategy

- **Coexistence:** All property tests run alongside existing example-based tests inside the standard `pytest` and `bun test` commands (and therefore in `scripts/verify.py` and GitHub Actions CI).
- **Example counts & runtime:** No artificial hard cap on runtime. Use standard or generous example counts (`@settings` only where needed, e.g., to keep brute-force oracles fast or widen fuzzing coverage) so suites remain naturally fast and deterministic.
- **Reproducibility:** Rely on `hypothesis` and `fast-check` shrinking to isolate minimal counterexamples; include any discovered regression seed or explicit `@example(...)` when documenting a known bug.
- **Strict PR Concern Segregation on discovered bugs:** If a property test uncovers a real bug in production code, do **not** fix the production code inside PR #87. Open a follow-up GitHub issue documenting the minimal counterexample and keep PR #87 moving with a linked `@pytest.mark.xfail(strict=True, reason="Issue #...")` (Python) or documented `test.todo` / `test.skip` (TypeScript) rather than bundling a `fix(...)` or pausing #87.

---

## 9. Boundaries

- **Always:**
  - Run `python3 scripts/verify.py` before finishing changes or requesting review.
  - Keep `.hypothesis/` ignored in `.gitignore`.
  - Keep `backend/uv.lock` and `frontend/bun.lock` synchronized with manifests.
  - Assert meaningful domain invariants, algebraic laws, or small-N oracles rather than duplicating production code.
- **Ask first:**
  - When a property test uncovers a real production bug (decide between a prerequisite `fix(...)` PR vs. a tracked follow-up issue).
  - Adding any dependency beyond `hypothesis` and `fast-check`.
  - Changing CI configuration (`.github/workflows/ci.yml`).
- **Never:**
  - Modify application/runtime code (`backend/app/`, non-test files in `frontend/src/`) inside PR #87.
  - Commit `.hypothesis/` cache or `tasks/` scratchpads.
  - Manually edit version numbers in manifests.
  - Add `CHANGELOG.md` entries for purely internal `test(...)` changes.

---

## 10. Success Criteria

1. `docs/designs/property_based_testing.md` is reviewed and approved by the user.
2. `hypothesis` (dev) and `fast-check` (dev) are installed with synced lockfiles and `.hypothesis/` ignored.
3. Every Tier 1 and Tier 2 module listed in Section 3 has non-tautological property-based tests matching the invariants above.
4. `python3 scripts/verify.py` passes cleanly (version sync, lockfiles, `pytest`, `bun test`, `bun --bun run build`).
5. Any real production bugs or refactor candidates discovered during testing are explicitly documented and tracked as separate GitHub issues.
6. The diff contains zero edits to production runtime code (`backend/app/` and non-test `frontend/src/`).

---

## 11. Out of Scope (Deferred — V2 Backlog)

- **Stateful PBT (`RuleBasedStateMachine`):** Modeling multi-step receipt/refund/sync workflows against DB or state machines — deferred to avoid high setup complexity and flakiness in V1.
- **Decoupling `receipt_refunds.py`:** Completed in [#149](https://github.com/fabriziocacicia/my-firefly/issues/149) — pure cores extracted into `backend/app/services/receipt_refunds_core.py` with Hypothesis coverage in `backend/tests/test_receipt_refunds_properties.py`.
- **Automated cross-stack JSON fixture parity runner:** Running identical generated input vectors through Python and TypeScript implementations in a single harness — deferred (V1 tests mirrored invariants independently on both sides).
- **React UI / DOM fuzzing:** Random user event sequences against rendered components — deferred; existing Testing Library tests cover UI contracts better.

---

## 12. Resolved Decisions

1. **Test file naming:** Approved — dedicated files (`backend/tests/test_<domain>_properties.py` and colocated `frontend/src/**/*.properties.test.ts`).
2. **Scope of `scripts/release_changelog.py`:** Included in Tier 2.
3. **Bug handling policy:** Track discovered production bugs in separate follow-up GitHub issues and keep PR #87 moving with linked `@pytest.mark.xfail(strict=True)` (Python) or documented `test.todo`/`test.skip` (TypeScript).

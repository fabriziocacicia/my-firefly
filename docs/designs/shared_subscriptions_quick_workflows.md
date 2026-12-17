# Spec: Shared Subscriptions in Quick Workflows (Spotify & iCloud+) — V1

*   **Author:** Fabrizio & Antigravity
*   **Status:** Accepted (Implemented)
*   **Date:** 2026-12-16
*   **Issue:** [#2](https://github.com/fabriziocacicia/my-firefly/issues/2) — *feat: shortcuts page* (Shared Subscriptions V1)
*   **Prerequisite:** [#92](https://github.com/fabriziocacicia/my-firefly/issues/92) / [PR #93](https://github.com/fabriziocacicia/my-firefly/pull/93) — `people` module *(merged into `main`)*
*   **Related:** [#79](https://github.com/fabriziocacicia/my-firefly/issues/79) (Subscriptions page, recurrences & historical recognition), [#80](https://github.com/fabriziocacicia/my-firefly/issues/80), [#82](https://github.com/fabriziocacicia/my-firefly/issues/82)
*   **Ideation:** [people-and-shared-subscriptions.md](../ideas/people-and-shared-subscriptions.md)
*   **Module ID:** `shared-subscriptions` *(Phase 0 Capability Map: `people → shared-subscriptions`)*

--------------------------------------------------------------------------------

## 1. Objective & Scope

Currently, `Quick Workflows` (`WorkflowsPage.tsx`) contains a generic *Family Subscription Replicator* widget (`POST /api/v1/workflows/family-plan-entry`) that posts a single unsplit withdrawal transaction to one expense account with an English description (`Spotify Family - November 2026`). This does not reflect real Firefly III accounting:

- Shared family plans are entered as **multi-split withdrawals** dividing the personal share (to a personal expense account such as `Spotify` or `Apple`, with category `Subscriptions`, a Firefly `Bill`, and personal tags) from each co-subscriber's share (to their `IOU` liability account linked via the `People` directory, with category `Purchase for others`, no `Bill`, and `Splitwise` tags).
- Share weights can be non-uniform (e.g., `2x` on iCloud+ for one member).
- When `total_amount_cents` is not evenly divisible by total weights, one recipient absorbs the exact `-0.01 €` remainder (default `self`, overridable in preview).
- **iCloud+** is prepaid before the covered month and supports mixed payments from `Apple App Store Balance` + a fallback card, requiring **two Firefly withdrawal groups** when credit partially covers the bill.

### Fixed in Code (V1) vs. User-Configured from UI

- **Fixed in code for V1:**
  - Two seeded subscription slots: **`spotify`** (`Spotify`) and **`icloud`** (`iCloud+`).
  - Title template format: `"Abbonamento Spotify {month} {year}"` and `"Abbonamento iCloud+ {month} {year}"` using Italian month names (`Gennaio` … `Dicembre`).
  - Default billing-month suggestion offset relative to the chosen charge date: `0` (same month) for `spotify`, `+1` (next month) for `icloud` — always proposed as an editable **Billing Month & Year** selector in Quick Add.
  - Mixed-credit capability flag: `supports_mixed_credit = False` for `spotify`, `True` for `icloud`.
  - Maximum total participants cap (`max_participants = 6`): **`You` + up to 5 distinct co-subscribers** for both `spotify` and `icloud` (counting distinct active participants rather than share weights, so a member may still hold `weight >= 2`).
- **100% configured by the user from UI (starts unconfigured/empty):**
  - Monthly total amount, `self` share weight, default `-0.01 €` rounding target (`self` or a specific member).
  - Personal expense destination account (`Spotify` / `Apple`), optional Firefly `Bill`, optional credit asset account (`Apple App Store Balance`), and remembered last fallback card.
  - Co-subscriber members (picked from `People` having an `IOU` liability in `EUR`) and integer share weights.
  - Personal category & tags and member IOU category & tags.

*(Note: While V1 exposes only `spotify` and `icloud` in the UI, the underlying SQLModel schema and service engine are data-driven so V2 can add arbitrary user-defined subscriptions without rewriting the core math or execution logic.)*

### Goals (V1)

1. **Configurable Data-Driven Subscription Store (`shared_subscription`, `shared_subscription_member`):** Persist user configuration cleanly in SQLite (integer cents, weights, Firefly account IDs, tags, categories, `Bill`, last fallback card), seeded lazily/idempotently with empty `spotify` and `icloud` slots.
2. **Exact Integer-Cent & Mixed-Credit Planner (Shared Preview + Execute Engine):** Compute deterministic splits via `ceil(total_cents / total_weight)`, let the user inspect and adjust the `-0.01 €` target or one-off monthly overrides before posting, plan 1 or 2 Firefly transactions for mixed Apple credit (splitting `self` first and attaching `bill_id` to both personal splits), and flag edge cases if a friend's share must be split.
3. **Replace Legacy Family Plan Widget in `Quick Workflows`:** Keep the existing *Buoni Pasto / Split Payment Wizard* untouched and replace *Family Subscription Replicator* + `POST /api/v1/workflows/family-plan-entry` with modular **Spotify** and **iCloud+** cards featuring inline Quick Add + a **Configure** modal.
4. **Live Firefly Anti-Duplicate Warning & Fallback Card Memory:** Search Firefly live for matching descriptions before posting (non-blocking warning with explicit confirmation bypass), fetch live `Apple App Store Balance` as an editable proposal, and persist `last_fallback_asset_account_id` after execution.
5. **Protect `Person` Referential Integrity:** Block `DELETE /api/v1/people/{person_id}` with `409 Conflict` when that `Person` is still a member of one or more shared subscriptions, listing the blocking subscription name(s).

### Out of Scope (Deferred / V2 Backlog)

- **Dedicated top-level `Subscriptions` navigation page, recurrences/schedules, and historical Firefly transaction recognition (`#79`):** Including reconciliation of past `0.01 €` rounding deltas recorded on `Margins` accounts when a friend previously settled at a rounded amount.
- **Remaining Issue `#2` shortcuts (*Autolavaggio X*, *Soldi trovati*) and *Buoni Pasto* redesign:** Kept separate so V1 ships cleanly.
- **Arbitrary custom subscription creation UI and non-EUR subscription workflows (V2):** Backend table/services are extensible; UI V1 covers `spotify` and `icloud` in `EUR`.
- **Creating Firefly III accounts, Bills, or shadow balances locally:** Firefly III remains the single source of truth; the companion only stores local configuration IDs and `last_fallback_asset_account_id`.

--------------------------------------------------------------------------------

## 2. Critical User Journeys (CUJs)

### CUJ 1: First-Time UI Configuration of Spotify or iCloud+
*   **Given:** The user opens `Quick Workflows` on a fresh or migrated DB where `spotify` and `icloud` slots exist in an unconfigured state.
*   **When:** The user clicks **Configure** on the **Spotify** (or **iCloud+**) card.
*   **Then:**
    - The UI opens `SharedSubscriptionConfigModal`, where the user enters the monthly total (`20.99 €` / `9.99 €`), personal weight (default `1`), picks the personal expense destination account (`StoreCombobox`), optional Firefly `Bill`, optional credit asset account (shown for `icloud`, e.g., `Apple App Store Balance`), personal & member categories (`CategoryCombobox`), personal & member tags, and adds members from `People` (filtering to `People` with a linked `EUR` `IOU` liability account) with integer weights (e.g., Riccardo `2x`).
    - Saving stores the configuration locally; the Quick Add form immediately becomes ready to execute. Missing `EUR` IOU links or incomplete required fields display clear actionable validation hints (e.g., linking directly to `Accounts & Chains → People`).

### CUJ 2: Fast Monthly Entry — Spotify
*   **Given:** `Spotify` is configured (e.g., `20.99 €`, self weight `1`, 5 members weight `1`, `Spotify` expense account, `Spotify Family` bill).
*   **When:** The user selects date/time (defaults to today + current time or noon? see §7.2: current local date & time), reviews/adjusts the pre-suggested Italian billing month & year (defaults to charge date's month), and selects the payment card (pre-selected with `last_fallback_asset_account_id`).
*   **Then:**
    - Without mutating Firefly or saved settings, the backend `preview` endpoint returns the exact Firefly split payload (`Abbonamento Spotify <Mese> <Anno>`, `20.99 €`, 6 splits: `3.49 €` personal with `Bill` & personal tags/category, `5 × 3.50 €` to each friend's `IOU` with member category/tags and `bill_id: null`).
    - Clicking any split's `-0.01 €` pill moves the rounding cent interactively to that recipient in the live preview.
    - Clicking **Create in Firefly** posts the single split withdrawal with `apply_rules: False` and confirms the created Firefly transaction ID.

### CUJ 3: Fast Monthly Entry — iCloud+ with Mixed Apple App Store Credit
*   **Given:** `iCloud+` (`9.99 €`, self `1x`, Martina `1x`, Riccardo `2x`, total weight `4`) has `Apple App Store Balance` configured as `credit_asset_account_id`.
*   **When:** The user opens `Quick Workflows` (or selects `icloud` date/time).
*   **Then:**
    - Live Firefly balance for `Apple App Store Balance` is fetched read-only and **proposed** (never forced) in an editable **"Apple Credit Used (€)"** input (`min(live_balance, total_cents)`, or `0.00` if `live_balance <= 0`), alongside quick **`0 €`** and **`Max`** chips.
    - If `0 < credit_used < total`:
      - The planner splits across **2 transaction groups** sharing the identical naive timestamp (`YYYY-MM-DDTHH:MM:00`) and description (`Abbonamento iCloud+ <Mese> <Anno>`):
        1. **Credit TX** (source = `Apple App Store Balance`): fills whole compatible member shares if helpful + part or all of the personal `Apple` share (splitting `self` first!).
        2. **Card TX** (source = `fallback_asset_account_id`): pays the remaining portion of the personal `Apple` share (if split) and all remaining whole member shares.
      - Both personal `Apple` splits carry `bill_id` (Option A) so Firefly attributes the full personal share (`2.49 €`) to the `iCloud+ with 2TB storage` bill.
      - If no subset of whole member shares allows keeping every friend's share unsplit (edge case), the planner splits at most one friend share and surfaces a visible amber warning badge in preview before submit.
    - On submit, `last_fallback_asset_account_id` is saved for next time (only if a card transaction was used).

### CUJ 4: One-Off Monthly Overrides & Live Anti-Duplicate Guard
*   **Given:** For a single month, a subscription price changes temporarily, one friend opts out (`weight = 0`), or the target month's transaction already exists on Firefly.
*   **When:** The user opens the card's **This month only** override drawer or types a billing month matching an existing Firefly transaction.
*   **Then:**
    - One-off overrides recalculate the live preview and execute without altering the saved `shared_subscription` config.
    - If Firefly search returns a transaction matching `description` (and/or month prefix), the preview shows an amber **Possible duplicate on Firefly** banner listing matched date(s), amount(s), and description(s); the **Create** button requires checking **"Create anyway (allow duplicate)"** (`allow_duplicate = True`) before posting.

### CUJ 5: Protecting `Person` Integrity on Delete
*   **Given:** `Martina Puccio` is listed as a member in `iCloud+` (and/or `Spotify`).
*   **When:** Someone calls `DELETE /api/v1/people/{martina_id}` from `Accounts & Chains → People`.
*   **Then:** The backend rejects the deletion with `409 Conflict` (`"Cannot delete 'Martina Puccio' because they are a member of: iCloud+. Remove them from those subscriptions first."`), preventing broken subscription configurations.

--------------------------------------------------------------------------------

## 3. Data Model & Alembic Migration (`0023_shared_subscriptions`)

All new SQLModel classes live in `backend/app/models/shared_subscription.py` and are re-exported in `backend/app/models/__init__.py` so Alembic `env.py` discovers metadata automatically.

### 3.1 `shared_subscription` Table (`SharedSubscription`)

All monetary columns store **integer minor units (cents)** (`total_amount_cents >= 0`) to guarantee zero IEEE-754 floating-point drift.

| Column | Type | Constraints / Notes |
| :--- | :--- | :--- |
| `id` | `INTEGER` | PK, autoincrement |
| `slug` | `VARCHAR(32)` | `NOT NULL`, `UNIQUE`, indexed (`"spotify"`, `"icloud"`) |
| `display_name` | `VARCHAR(64)` | `NOT NULL` (`"Spotify"`, `"iCloud+"`) |
| `title_template` | `VARCHAR(128)` | `NOT NULL` (e.g. `"Abbonamento Spotify {month} {year}"`) |
| `default_month_offset` | `INTEGER` | `NOT NULL`, default `0` (`0` for Spotify, `1` for iCloud+) |
| `supports_mixed_credit` | `BOOLEAN` | `NOT NULL`, default `False` (`False` Spotify, `True` iCloud+) |
| `currency_code` | `VARCHAR(16)` | `NOT NULL`, default `"EUR"` (normalized uppercase) |
| `total_amount_cents` | `INTEGER` | `NOT NULL`, default `0` (`> 0` required before preview/execute unless overridden) |
| `self_weight` | `INTEGER` | `NOT NULL`, default `1` (`>= 1`) |
| `default_rounding_target_person_id` | `INTEGER` | `FK -> person.id (ON DELETE SET NULL)`, nullable (`None` = `self`) |
| `personal_expense_account_id` | `INTEGER` | Nullable (Firefly expense account ID for self share) |
| `bill_id` | `INTEGER` | Nullable (Firefly Bill ID attached only to self splits) |
| `credit_asset_account_id` | `INTEGER` | Nullable (Firefly asset account ID e.g. `Apple App Store Balance`; only used when `supports_mixed_credit=True`) |
| `last_fallback_asset_account_id` | `INTEGER` | Nullable (remembered last card/asset account ID used on execute) |
| `personal_category_name` | `VARCHAR(128)` | Nullable (e.g. `"Subscriptions"`) |
| `member_category_name` | `VARCHAR(128)` | Nullable (e.g. `"Purchase for others"`) |
| `personal_tags` | `JSON` | `NOT NULL`, default `[]` (`list[str]`) |
| `member_tags` | `JSON` | `NOT NULL`, default `[]` (`list[str]`) |
| `created_at` | `DATETIME` | UTC default |
| `updated_at` | `DATETIME` | UTC default |

### 3.2 `shared_subscription_member` Table (`SharedSubscriptionMember`)

| Column | Type | Constraints / Notes |
| :--- | :--- | :--- |
| `id` | `INTEGER` | PK, autoincrement |
| `subscription_id` | `INTEGER` | `FK -> shared_subscription.id (ON DELETE CASCADE)`, `NOT NULL`, indexed |
| `person_id` | `INTEGER` | `FK -> person.id (ON DELETE RESTRICT)`, `NOT NULL`, indexed |
| `weight` | `INTEGER` | `NOT NULL`, default `1` (`>= 1` in saved config) |
| `sort_order` | `INTEGER` | `NOT NULL`, default `0` |
| `created_at` | `DATETIME` | UTC default |
| `updated_at` | `DATETIME` | UTC default |

**Unique Constraint / Index:**
- `uq_shared_subscription_member_sub_person` (`UNIQUE INDEX` on `shared_subscription_member (subscription_id, person_id)`): a `Person` appears at most once per subscription.
- `SharedSubscription.members`: ordered by `(sort_order, id)` with `cascade="all, delete-orphan"`.

### 3.3 `Person` Deletion Guard (`backend/app/services/people.py`)

Update `delete_person(session, person_id)` so before deleting `Person`, it checks `SharedSubscriptionMember`:

- Query distinct `SharedSubscription.display_name` joined on `SharedSubscriptionMember.person_id == person_id`.
- If non-empty: raise `HTTPException(status_code=409, detail=f"Cannot delete '{person.display_name}' because they are a member of: {', '.join(names)}. Remove them from those subscriptions first.")`.
- Note: `SharedSubscription.default_rounding_target_person_id` uses `ON DELETE SET NULL` (though anyone eligible for rounding target is normally a member and thus protected first).

### 3.4 Idempotent V1 Slot Bootstrap

Define `BUILTIN_SUBSCRIPTION_SLOTS` in `backend/app/services/shared_subscriptions.py`:

1. `slug="spotify"`, `display_name="Spotify"`, `title_template="Abbonamento Spotify {month} {year}"`, `default_month_offset=0`, `supports_mixed_credit=False`, `max_participants=6`.
2. `slug="icloud"`, `display_name="iCloud+"`, `title_template="Abbonamento iCloud+ {month} {year}"`, `default_month_offset=1`, `supports_mixed_credit=True`, `max_participants=6`.

On `ensure_builtin_subscriptions(session)` (called by list/get endpoints, idempotent via `IntegrityError` safety or slug lookup), insert any missing V1 slot with **empty/unconfigured** `total_amount_cents=0`, `personal_expense_account_id=None`, `members=[]`, etc. Neither migration nor startup invents Firefly account IDs or hardcoded prices.

### 3.5 Alembic Migration (`0023_shared_subscriptions.py`)

- `revision = "0023_shared_subscriptions"`
- `down_revision = "0022_people_and_account_links"`
- Guarded idempotently with `sa.inspect(bind)` checking table names and index names (`ix_shared_subscription_slug`, `ix_shared_subscription_member_subscription_id`, `ix_shared_subscription_member_person_id`, `uq_shared_subscription_member_sub_person`).
- `downgrade()` drops `shared_subscription_member` then `shared_subscription` if present.

--------------------------------------------------------------------------------

## 4. Integer-Cent Split Math & Mixed Payment Algorithm

All planning runs in `backend/app/services/shared_subscriptions.py` (`plan_subscription_transactions`), shared identically by both `/preview` and `/execute`.

### 4.1 Equal Weight-Based Share Calculation (in Integer Cents)

Given `total_cents > 0`, `self_weight >= 1` (or `>= 0` in one-off overrides as long as `total_weight > 0`), active members `[(person, weight)]`, and `rounding_target`:

1. `total_weight = self_weight + sum(m.weight for m in active_members)` (must be `>= 1`).
2. `unit_ceil = (total_cents + total_weight - 1) // total_weight`
3. `remainder = unit_ceil * total_weight - total_cents` *(for evenly split totals ending in `.99` with weight `w`, `remainder == 1` cent — more generally `0 <= remainder < total_weight`).*
4. Each participant with `weight_i > 0` receives base cents `weight_i * unit_ceil`.
5. `rounding_target` (default `"self"`; or a `member` with `weight_target > 0` in this run) subtracts `remainder`:
   `target_cents = weight_target * unit_ceil - remainder`.
   - Validate `target_cents > 0` (reject degenerate inputs like `total_cents = 1`, `total_weight = 10` with `400 Bad Request`).
6. Invariant: `sum(all_share_cents) == total_cents`.

**Worked V1 Examples:**
- **Spotify (`20.99 €` = `2099` cents, `self=1`, 5 members `1` each → `total_weight=6`):**
  - `unit_ceil = (2099 + 5) // 6 = 350` (`3.50 €`)
  - `remainder = 350 * 6 - 2099 = 1` (`0.01 €`)
  - `self` (`Spotify`): `349` (`3.49 €`), each of 5 friends: `350` (`3.50 €`). Sum = `349 + 5 * 350 = 2099`.
- **iCloud+ (`9.99 €` = `999` cents, `self=1`, Martina `1`, Riccardo `2` → `total_weight=4`):**
  - `unit_ceil = (999 + 3) // 4 = 250` (`2.50 €`)
  - `remainder = 250 * 4 - 999 = 1` (`0.01 €`)
  - `self` (`Apple`): `249` (`2.49 €`), Martina: `250` (`2.50 €`), Riccardo: `500` (`5.00 €`). Sum = `999`.

### 4.2 Mixed Payment Transaction Planner (`plan_mixed_payment`)

Inputs: `shares = [self_share, member_share_1, ...]`, `credit_cents` (`0 <= credit_cents <= total_cents`), `credit_asset_account_id`, `fallback_asset_account_id`.

1. **Case `credit_cents == 0`:**
   - Single **Card TX** (`source_id = fallback_asset_account_id`) containing all non-zero shares. `member_share_split = False`.
2. **Case `credit_cents == total_cents`:**
   - Single **Credit TX** (`source_id = credit_asset_account_id`) containing all non-zero shares (`fallback_asset_account_id` not used). `member_share_split = False`.
3. **Case `0 < credit_cents < total_cents` (Mixed Payment → 2 Transactions):**
   - Goal: Put `credit_cents` into Credit TX (`source_id = credit_asset_account_id`) and `total_cents - credit_cents` into Card TX (`source_id = fallback_asset_account_id`), preferring whole member shares + **splitting the `self` share first** so friend `IOU` accounts stay clean single splits whenever mathematically feasible.
   - **Step A — Try keeping all member shares unsplit:**
     - Find a subset $M_{\text{credit}} \subseteq \text{members}$ whose sum $S = \sum_{m \in M_{\text{credit}}} \text{cents}(m)$ satisfies:
       `max(0, credit_cents - self_cents) <= S <= credit_cents`
     - Since shared subscriptions have small member counts ($N \le 20$), exact subset-sum DP/search finds the optimal subset instantly:
       - If `credit_cents <= self_cents`: prefer $M_{\text{credit}} = \emptyset$ ($S = 0$), so Credit TX holds `(self_credit = credit_cents)` and Card TX holds `(self_card = self_cents - credit_cents) + all members`. *(Common case when `Apple App Store Balance` has e.g. `1.00 €` < `2.49 €`.)*
       - Otherwise pick subset $M_{\text{credit}}$ minimizing `(credit_cents - S)` while keeping `self_credit = credit_cents - S` cleanly in `[0, self_cents]` (splitting `self` only if `credit_cents - S > 0` and `< self_cents`).
       - Place $M_{\text{credit}}$ in Credit TX, $M \setminus M_{\text{credit}}$ in Card TX, `self_credit` in Credit TX (if `> 0`, **with `bill_id`**), and `self_cents - self_credit` in Card TX (if `> 0`, **with `bill_id`** per Option A).
       - `member_share_split = False`.
   - **Step B — Fallback edge case (`no whole-member subset avoids splitting a friend`):**
     - Example: `credit_cents = 3.00 €`, `self = 2.49 €`, Martina = `2.50 €`, Riccardo = `5.00 €` (cannot reach `[0.51, 3.00]`? Wait: here $S=2.50 \implies$ `self_credit = 0.50`! An unsplit-avoiding fallback actually happens when e.g. `self = 2.00 €`, member A = `5.00 €`, `credit_cents = 3.00 €`, where `[1.00, 3.00]` misses both `0` and `5.00`!).
     - Allocate **100% of `self_cents`** to Credit TX first, then pack whole members in ascending order that fit remaining credit, then split the smallest remaining member share across Credit TX (`rem`) and Card TX (`member_cents - rem`), setting **`member_share_split = True`** + adding an explicit warning object (`code="member_share_split"`, `person_name=...`, `credit_split_cents=...`, `card_split_cents=...`) in the preview response so the user sees it clearly before submitting.
   - Both planned transactions receive identical `date_time` (naive `YYYY-MM-DDTHH:MM:00`) and `description` (`title_template.format(month=italian_month, year=year)`).

### 4.3 Ordering & Partial Failure Handling on Two-Transaction Execute

When posting 2 transactions in `execute_subscription`:
1. Post **Credit TX** (`Apple App Store Balance`) first, extracting created Firefly `group_id` from `resp["data"]["id"]`.
2. Post **Card TX** (`fallback_asset_account_id`) second.
3. **If Credit TX succeeds and Card TX fails:** return `HTTP 502` with structured detail including `created_credit_transaction_id` so the UI informs the user cleanly that TX 1 succeeded while TX 2 failed (preventing accidental double-posting of Credit TX).
4. **Update `last_fallback_asset_account_id`:** only after all planned transactions succeed (and only when a Card TX was posted, i.e., `credit_cents < total_cents`).

--------------------------------------------------------------------------------

## 5. Firefly III Integration

### 5.1 New `FireflyClient.get_all_bills()` & Router Endpoint

- Add `get_bills(page=1, limit=100)` + `get_all_bills()` to `backend/app/services/firefly.py` (`GET /api/v1/bills` via `_paginate_collection`, matching `get_all_categories`).
- Expose `GET /api/v1/firefly/bills` (`response_model=List[FireflyBillBrief]`) in `backend/app/api/v1/firefly.py`:
  - `FireflyBillBrief`: `id: int`, `name: str`, `active: bool = True`, `amount_min: Optional[str] = None`, `amount_max: Optional[str] = None`, `currency_code: Optional[str] = None`, `repeat_freq: Optional[str] = None`.
  - Filter active bills by default (or add `include_inactive: bool = False`, defaulting `False`, so configured subscriptions with inactive bills still resolve or warn cleanly).

### 5.2 Live Credit Balance & Anti-Duplicate Lookup

- On `GET /api/v1/shared-subscriptions` (and `/preview`):
  - If `supports_mixed_credit` and `credit_asset_account_id` is set, read live balance via `firefly_client.get_account_by_id(credit_asset_account_id, expected_type="asset")` (degrading gracefully in `GET` if Firefly is unreachable: `live_credit_balance_cents = None`, `firefly_reachable = False`).
- On `POST /api/v1/shared-subscriptions/{slug}/preview` (and verified on `execute` if not `allow_duplicate`):
  - Compute `description = format_subscription_title(sub.title_template, billing_month, billing_year)` (e.g., `"Abbonamento iCloud+ Gennaio 2027"`).
  - Run `firefly_client.search_transactions(query=f'description_is:"{description}"', page=1, limit=25)` in parallel with live validation lookups! *(Fallback gracefully if search raises transient error? Better: report `duplicate_check_error` warning or let preview succeed with `"Unable to verify duplicates right now"` warning rather than blocking preview if Firefly search hiccups; wait: if Firefly is completely down, preview validates accounts or surfaces 502 on execute.)* Let's make duplicate lookup filter exact case-insensitive match on split `description == description` (in case Firefly's search returns substring matches) and deduplicate by transaction group ID, returning `duplicate_matches: list[DuplicateMatchRead]` (`transaction_group_id`, `date`, `amount`, `description`, `source_name`).

### 5.3 Firefly Transaction Payload Conventions

Every created transaction uses:
- `"error_if_duplicate_hash": False`
- `"apply_rules": False` *(avoid Firefly rules altering carefully configured categories/tags/bills)*
- Naive ISO-8601 timestamp: `f"{charge_date.isoformat()}T{charge_time.strftime('%H:%M')}:00"` (matching `create_voucher_recharge_deposit`, so Firefly evaluates the user's configured timezone cleanly without UTC offset shift).
- Each split object inside `"transactions": [...]`:
  - `"type": "withdrawal"`
  - `"date": naive_iso_timestamp`
  - `"amount": f"{split_cents / 100:.2f}"`
  - `"description": description`
  - `"source_id": str(source_asset_account_id)`
  - `"destination_id": str(destination_account_id)`
  - `"category_name": category_name` *(omit or `None` if blank)*
  - `"bill_id": str(bill_id)` *(ONLY on `self` personal splits when `bill_id` is configured; omitted on all member `IOU` splits)*
  - `"tags": tags` *(e.g. `personal_tags` on `self`, `member_tags` on member `IOU`)*

### 5.4 Module 1 Boundary Usage

Member resolution strictly calls `app.services.people.get_person_account_for_currency(session, person_id, PersonAccountType.LIABILITY, sub.currency_code)` and `list_people_with_account_type(session, PersonAccountType.LIABILITY, sub.currency_code)`. The subscriptions module never imports `PersonAccountLink` directly for ad-hoc queries.

--------------------------------------------------------------------------------

## 6. Backend API Contract (`/api/v1/shared-subscriptions`)

Router file: `backend/app/api/v1/shared_subscriptions.py`, registered in `backend/app/api/router.py`, prefix `/shared-subscriptions`.
*(Also remove `FamilyPlanRequest` & `POST /api/v1/workflows/family-plan-entry` from `backend/app/api/v1/workflows.py` and `api.workflows.familyPlan` from `frontend/src/api/client.ts` after checking all callers.)*

### 6.1 Endpoints

| Method & Path | Purpose | Responses |
| :--- | :--- | :--- |
| `GET /api/v1/shared-subscriptions` | Ensure `spotify` & `icloud` slots exist; return full configs enriched live with Firefly account/bill names & `credit_asset_account` live balance | `200` |
| `GET /api/v1/shared-subscriptions/{slug}` | Get single subscription config + live enrichment | `200`, `404` |
| `PUT /api/v1/shared-subscriptions/{slug}` | Save subscription configuration (total cents, self weight, default rounding target, personal expense ID, optional bill/credit IDs, categories, tags, ordered members & weights) after validating Firefly IDs and checking every member `Person` has a `LIABILITY` link in `currency_code` | `200`, `400`, `404`, `409`, `502` |
| `POST /api/v1/shared-subscriptions/{slug}/preview` | Validate inputs + resolve live Firefly accounts/tags/categories/bill/sources + compute split & 1–2 transaction plan + check Firefly duplicates read-only | `200`, `400`, `404`, `409`, `502` |
| `POST /api/v1/shared-subscriptions/{slug}/execute` | Recompute authoritative plan server-side; block with `409` if duplicate exists and `allow_duplicate=False`; post 1–2 transactions to Firefly; persist `last_fallback_asset_account_id` if Card TX used | `201`, `400`, `404`, `409`, `502` |

### 6.2 Request / Response Shapes

```python
class SharedSubscriptionMemberConfigItem(BaseModel):
    person_id: int = Field(gt=0)
    weight: int = Field(ge=1)


class SharedSubscriptionConfigUpdate(BaseModel):
    currency_code: str = "EUR"
    total_amount_cents: int = Field(ge=1)
    self_weight: int = Field(ge=1)
    default_rounding_target_person_id: Optional[int] = Field(default=None, gt=0)
    personal_expense_account_id: int = Field(gt=0)
    bill_id: Optional[int] = Field(default=None, gt=0)
    credit_asset_account_id: Optional[int] = Field(default=None, gt=0)
    personal_category_name: Optional[str] = None
    member_category_name: Optional[str] = None
    personal_tags: List[str] = []
    member_tags: List[str] = []
    members: List[SharedSubscriptionMemberConfigItem] = []


class MonthlyMemberOverride(BaseModel):
    person_id: int = Field(gt=0)
    weight: int = Field(ge=0)  # 0 = skip for this month only


class SubscriptionPreviewRequest(BaseModel):
    charge_date: date
    charge_time: dt_time
    billing_month: int = Field(ge=1, le=12)
    billing_year: int = Field(ge=2000, le=2100)
    fallback_asset_account_id: Optional[int] = Field(default=None, gt=0)
    credit_amount_cents: int = Field(default=0, ge=0)
    rounding_target_person_id: Optional[int] = Field(default=None, gt=0)  # None = self
    override_total_amount_cents: Optional[int] = Field(default=None, ge=1)
    override_self_weight: Optional[int] = Field(default=None, ge=0)
    member_overrides: Optional[List[MonthlyMemberOverride]] = None


class SubscriptionExecuteRequest(SubscriptionPreviewRequest):
    allow_duplicate: bool = False
```

- **Key Read Fields (`SharedSubscriptionRead`):**
  - Config fields + `max_participants: Optional[int]` (`6` for Spotify and iCloud+) + `is_configured: bool` (`total_amount_cents > 0 and personal_expense_account_id is not None`) + `missing_config_reasons: list[str]` + `live_credit_balance_cents: Optional[int]` + resolved `personal_expense_account_name`, `bill_name`, `credit_asset_account_name`, `last_fallback_asset_account_name`, and `members[]` enriched with `display_name`, `liability_account_id`, `liability_account_name`, `has_valid_liability`.
- **Key Preview Fields (`SubscriptionPreviewResponse`):**
  - `description`, `charge_timestamp`, `total_amount_cents`, `credit_amount_cents`, `card_amount_cents`, `unit_ceil_cents`, `remainder_cents`, `active_rounding_target_person_id` (`null` = self), `shares[]` (each participant's `recipient_key` (`"self"` | `person:<id>`), `display_name`, `weight`, `amount_cents`, `is_rounding_recipient`, `destination_account_id`, `destination_account_name`), `planned_transactions[]` (each with `role`: `"credit"` | `"card"`, `source_account_id`, `source_account_name`, `total_cents`, `splits[]`), `warnings[]`, `duplicate_matches[]`, `requires_duplicate_confirmation: bool`.

--------------------------------------------------------------------------------

## 7. Frontend Architecture & UX

### 7.1 `WorkflowsPage.tsx` Layout

- Retain the existing header (`Quick Workflows & Automation`) and the **Buoni Pasto / Split Payment Wizard** card on the left.
- Replace *Family Subscription Replicator* with `<SharedSubscriptionsSection />` rendering balanced compact **Spotify** and **iCloud+** launcher cards side-by-side (`md:grid-cols-2`), keeping *Buoni Pasto / Split Payment Wizard* immediately visible below without scrolling.
- Fetch `api.firefly.getAssetAccounts()`, `api.sharedSubscriptions.list()`, `api.people.list()`, `api.firefly.getBills()`, `api.firefly.getCategories()`, and `api.firefly.getTags()` in parallel when `Quick Workflows` loads. `/preview` requests only trigger after opening **Log Payment** on a configured subscription.

### 7.2 Compact Launcher Card & 2-Column Log Modal (`SharedSubscriptionCard.tsx`, `SharedSubscriptionLogModal.tsx`)

- **Launcher Card (`SharedSubscriptionCard.tsx`):**
  - If `!sub.is_configured`: delegates to `<UnconfiguredSubscriptionCard />`, prompting the user to click **Configure** and choose accounts, monthly price, and members.
  - If configured: displays service icon + title + monthly amount pill (`€20.99 / mo`), **Configure** icon button, total participants + computed personal share (`{N} people • You €X.XX + K shared`), personal expense account, optional Bill badge, remembered fallback card, live credit balance row (for mixed-credit subscriptions like iCloud+), and primary **`Log {DisplayName} Payment`** CTA.
- **2-Column Log Payment Modal (`SharedSubscriptionLogModal.tsx`):**
  - Opens a wide (`max-w-5xl`) accessible modal (`Escape` + `Tab` focus trap) with **Fast Execution Inputs** on the left and **`LiveSplitPreview`** always visible beside them on the right, plus a sticky footer summary and submit button:
  1. **Charge Date & Time:** `date` input (default today) + `time` input (default current local `HH:MM`).
  2. **Billing Month & Year (Editable!):** Pre-suggested automatically when `charge_date` changes (`default_month_offset`: same month for Spotify, next month rolling `Dec -> Jan YYYY+1` for iCloud+) — **unless** the user manually edited month/year in this session, with quick **`←` / `→` month stepper buttons** + Month `<select>` (Italian names `Gennaio`–`Dicembre`) + Year input so changing `"Dicembre 2026"` → `"Gennaio 2027"` takes one click.
  3. **Payment Source(s):**
     - When `sub.supports_mixed_credit && sub.credit_asset_account_id`: **"Apple Credit Used (€)"** numeric input pre-filled with `min(live_credit_balance_cents, total_amount_cents)` (editable proposal!), displaying live balance (`Live balance: €X.XX`) + **`0 €`** and **`Max`** quick buttons. If `credit_amount < total_amount`, card selector is required and enabled; if `credit_amount === total_amount`, card selector clearly indicates full coverage by credit.
     - **Card / Bank Asset Selector:** Pre-filled with `sub.last_fallback_asset_account_id` (or first active bank/cash asset if unset).
  4. **One-Off Monthly Overrides (`This month only` collapsible):**
     - Collapsed by default so normal months require only 1 click.
     - Allows temporary edit of `Total (€)`, `Self weight`, and toggling/editing individual member weights (including `0` to skip for that month) without changing saved config.
  5. **Interactive Live Preview Panel (`LiveSplitPreview.tsx`):**
     - Debounced (~120ms) `POST /api/v1/shared-subscriptions/{slug}/preview` whenever inputs change inside the modal.
     - Displays exact Firefly description badge (`"Abbonamento iCloud+ Gennaio 2027"`).
     - Displays every recipient row with weight pill (`1x`, `2x`), EUR amount, destination account (`Spotify` / `Apple` or `IOU ...`), and an interactive **`-0.01 €` rounding pill** (when `remainder_cents > 0`, highlighted on the active recipient and clickable on any active recipient row to move the `-0.01 €` live!).
     - **`Planned Firefly Transactions` disclosure:** Collapsed by default when there is a single transaction and no warnings; automatically expanded when mixed credit creates 2 transaction groups (`Credit TX` + `Card TX`) or warnings exist. Split rows stack badges below destination account with fixed right-aligned amounts so amounts never wrap under tags.
     - If `duplicate_matches.length > 0`: renders an amber **Possible duplicate found in Firefly** alert listing existing dates/amounts and a checkbox **"Confirm posting anyway (duplicate check acknowledged)"** that enables Submit.
  6. **Submit Feedback (`SharedSubscriptionSuccessModal.tsx`):**
     - On successful `/execute`, `SharedSubscriptionLogModal` closes immediately (preventing redundant `/preview` calls or a false self-duplicate warning on the transaction just posted) and transitions to a compact `SharedSubscriptionSuccessModal` summarizing the created Firefly description, transaction IDs/amounts, refreshed credit balance, and non-blocking warnings until the user dismisses with **Done**. Failures (e.g. `502` partial failure) keep `SharedSubscriptionLogModal` open with all inputs intact.

### 7.3 Configuration Modal (`SharedSubscriptionConfigModal.tsx`)

Accessible via the card's **Configure** button:
- Editable `Total Amount (€)`, `Self Weight`, `Default -0.01 € Target` (`Self` or one of the selected members), `Personal Expense Account` (`StoreCombobox`), `Firefly Bill` (select from `GET /api/v1/firefly/bills`, optional), `Credit Asset Account` (shown when `supports_mixed_credit`, filtered to active asset accounts, optional), `Personal Category` & `Member Category` (`CategoryCombobox` populated from `GET /api/v1/firefly/categories`), `Personal Tags` & `Member Tags` (autocomplete combobox populated from `GET /api/v1/firefly/tags`, allowing selection or custom tags), and **Co-Subscribers (`Members`)** picker:
  - Lists all `People` from `GET /api/v1/people` alongside their `EUR` `IOU` liability link status (disabling or linking to `Accounts & Chains → People` if a person lacks an `IOU` link in `currency_code`).
  - Add/remove members and set integer weights (`>= 1`).
  - Previews the read-only Firefly title template (`Abbonamento Spotify <Mese> <Anno>` / `Abbonamento iCloud+ <Mese> <Anno>`) so the user sees how `Personal` and `Members` config maps to Firefly.

--------------------------------------------------------------------------------

## 8. Commands, Project Structure, Code Style, Testing Strategy & Boundaries

### 8.1 Verification Commands

```bash
python3 scripts/check_version_sync.py
cd backend && uv lock --check && uv run pytest
cd frontend && bun test && bun --bun run build
python3 scripts/release_changelog.py extract   # when CHANGELOG.md is updated
```

### 8.2 Project Structure

```text
backend/
  app/
    models/shared_subscription.py            # SharedSubscription, SharedSubscriptionMember
    models/__init__.py                       # Export new models
    services/shared_subscriptions.py         # Seed/CRUD, integer-cent split & mixed planner, Firefly preview/execute
    services/people.py                       # Update delete_person() to block with 409 if used in subscriptions
    services/firefly.py                      # Add get_bills() / get_all_bills()
    api/v1/shared_subscriptions.py           # /api/v1/shared-subscriptions endpoints
    api/v1/firefly.py                        # Add GET /api/v1/firefly/bills
    api/v1/workflows.py                      # Remove legacy /family-plan-entry endpoint
    api/router.py                            # Register shared_subscriptions.router
  migrations/versions/
    0023_shared_subscriptions.py             # Create shared_subscription & shared_subscription_member tables
  tests/
    test_shared_subscriptions.py             # Split math, mixed planner, config validation, execute, 409 person guard, 502 partial fail
    test_firefly_service.py                  # Add get_all_bills() test
    test_canonical_schema_migration.py       # Add 0023 upgrade/downgrade test
frontend/
  src/
    types/index.ts                           # SharedSubscription, Preview, Execute, FireflyBillBrief types
    api/client.ts                            # api.sharedSubscriptions.*, api.firefly.getBills(); remove familyPlan
    pages/WorkflowsPage.tsx                  # Replace Family Subscription Replicator with SharedSubscriptionsSection
    components/workflows/
      SharedSubscriptionsSection.tsx         # Loads subscriptions, People & config directories; coordinates modals
      SharedSubscriptionCard.tsx             # Compact launcher card (unconfigured state or quick summary + Log Payment CTA)
      SharedSubscriptionLogModal.tsx         # Wide 2-column Log Payment modal (inputs, month stepper, mixed credit, overrides)
      SharedSubscriptionSuccessModal.tsx     # Compact post-submit confirmation dialog (TX IDs, totals & refreshed balance)
      SharedSubscriptionConfigModal.tsx      # Full UI configuration modal
      LiveSplitPreview.tsx                   # Interactive -0.01 € preview, collapsible 1–2 TX details & duplicate warning
      SharedSubscriptionsSection.test.tsx    # Config save, launcher card, 2-col modal, -0.01 € shift, mixed credit, duplicate warning
```

### 8.3 Code Style Example (Integer-Cent Splitter)

```python
def compute_weighted_cents_shares(
    *,
    total_cents: int,
    weights: Sequence[tuple[str, int]],
    rounding_recipient_key: str,
) -> tuple[int, int, dict[str, int]]:
    """Divide total_cents using integer ceil shares, subtracting remainder from rounding_recipient_key."""
    total_weight = sum(w for _, w in weights)
    if total_weight <= 0:
        raise HTTPException(status_code=400, detail="Total share weight must be at least 1")
    unit_ceil = (total_cents + total_weight - 1) // total_weight
    remainder = unit_ceil * total_weight - total_cents
    shares = {key: weight * unit_ceil for key, weight in weights if weight > 0}
    if rounding_recipient_key not in shares:
        raise HTTPException(status_code=400, detail="Rounding target has zero weight")
    shares[rounding_recipient_key] -= remainder
    if shares[rounding_recipient_key] <= 0:
        raise HTTPException(status_code=400, detail="Total amount too small for configured weights")
    return unit_ceil, remainder, shares
```

### 8.4 Testing Strategy

- **Backend (`uv run pytest`):**
  - `test_shared_subscriptions.py`:
    - Lazy V1 slot bootstrap creates unconfigured `spotify` and `icloud` only once.
    - Exact integer-cent splits for `20.99 € / 6` (Spotify) and `9.99 € / 4` (iCloud+, including `2x` member weight), shifting `-0.01 €` to a selected member, zero remainder cases (`10.00 € / 4`), and one-off monthly overrides without mutating saved config.
    - Mixed-credit planner (`0`, `partial < self`, `partial > self` picking whole friend subset, `full == total`, and edge case forcing `member_share_split` warning), verifying Option A attaches `bill_id` to **both** personal splits and never to friend `IOU` splits.
    - `PUT /api/v1/shared-subscriptions/{slug}` rejecting members without a `LIABILITY` link in `currency_code` (`409`), rejecting non-EUR/missing Firefly accounts (`404`/`502`), and rejecting invalid weights.
    - `POST .../execute`: `apply_rules=False`, naive timestamps, saving `last_fallback_asset_account_id` only when card used, `409` when Firefly duplicate exists without `allow_duplicate=True`, and `502` returning TX 1 ID when TX 2 fails.
    - `DELETE /api/v1/people/{id}` returning `409 Conflict` when referenced in `shared_subscription_member`.
  - `test_firefly_service.py`: `get_all_bills()` pagination and `/api/v1/firefly/bills`.
  - `test_canonical_schema_migration.py`: migration `0023_shared_subscriptions` upgrade/downgrade parity.
- **Frontend (`bun test` + `bun --bun run build`):**
  - `SharedSubscriptionsSection.test.tsx`: renders unconfigured prompt + opens `SharedSubscriptionConfigModal` to save Spotify/iCloud+ config, pre-suggests Italian month (`offset 0` vs `+1` rolling Dec → Jan) while letting user change it, clicks `-0.01 €` chip to re-preview on another member, edits proposed `Apple App Store Balance` (`0 €` / `Max` / custom partial amount) showing 2 planned transactions, surfaces live duplicate warning requiring checkbox confirmation before execute, and tests *Buoni Pasto* still works alongside.

### 8.5 Boundaries

- **Always:** Keep all money math in integer cents; share one single planning function between `/preview` and `/execute`; read `Person` liability links via `app.services.people` boundary helpers; validate Firefly IDs and run full `pytest`, `bun test`, `bun --bun run build`, `check_version_sync.py`, and `release_changelog.py extract`; update `CHANGELOG.md` under `## [Unreleased]`.
- **Ask first:** Changing split rounding or `Bill` attachment rules, adding write actions to other workflows (*Buoni Pasto*), or expanding UI V1 beyond `spotify` & `icloud`.
- **Never:** Mutate Firefly III accounts or Bills; post to Firefly without `apply_rules=False` and explicit preview/duplicate safeguards; persist one-off monthly overrides back into saved subscription config; hardcode Firefly account IDs in code or migrations; commit `tasks/` or `docs/intent/` or edit version numbers manually.

--------------------------------------------------------------------------------

## 9. Success Criteria & Open Questions

### Success Criteria

- [x] Migration `0023_shared_subscriptions` upgrades and downgrades cleanly on SQLite, keeping local metadata independent of Firefly balances.
- [x] `Spotify` and `iCloud+` start unconfigured and can be completely configured from UI (`total_amount`, `self_weight`, expense account, Bill, Apple Credit account, categories, tags, members from `People` with weights, default rounding target).
- [x] Quick Add proposes the Italian billing month (`+0` for Spotify, `+1` for iCloud+) while letting the user freely edit month & year, and proposes live `Apple App Store Balance` as an editable value.
- [x] Interactive preview matches Firefly payloads byte-for-byte (`20.99 €` → `3.49 €` + `5 × 3.50 €`; `9.99 €` → `2.49 €` + `2.50 €` + `5.00 €`; clickable `-0.01 €` relocation; 1 or 2 transactions for mixed credit splitting personal `Apple` share first with `bill_id` on both personal splits; live duplicate warning).
- [x] Executing posts exact Firefly withdrawals (`apply_rules=False`, naive timestamp) and saves `last_fallback_asset_account_id` for next month.
- [x] Deleting a `Person` referenced by a subscription is blocked with `409 Conflict` naming the blocking subscription(s).
- [x] Legacy *Family Subscription Replicator* is removed while *Buoni Pasto* continues working cleanly.
- [x] All backend (`uv run pytest`), frontend (`bun test`, `bun --bun run build`), version sync, and changelog checks pass.

### Open Questions

- *Nessuna domanda bloccante aperta:* tutte le scelte su configurabilità 100% UI, mese/anno editabile nel Quick Add con suggerimento automatico, guardia `409 Conflict` sulla cancellazione di `Person`, `Bill` su entrambe le split personali nei pagamenti misti (Opzione A) e descrizione split identica al titolo del gruppo sono state confermate dall'utente prima dell'avvio della Fase 2 (`planning-and-task-breakdown`).

# Spec: First-Class Person Entity & Multi-Currency Firefly Account Linking — V1

*   **Author:** Fabrizio & Antigravity
*   **Status:** Accepted (Implemented)
*   **Date:** 2026-12-14
*   **Issue:** [#92](https://github.com/fabriziocacicia/my-firefly/issues/92) — *feat: first-class Person entity and multi-currency Firefly account linking*
*   **Draft PR:** [#93](https://github.com/fabriziocacicia/my-firefly/pull/93)
*   **Related:** [#2](https://github.com/fabriziocacicia/my-firefly/issues/2) (consumer: `shared-subscriptions`), [#79](https://github.com/fabriziocacicia/my-firefly/issues/79), [#80](https://github.com/fabriziocacicia/my-firefly/issues/80), [#82](https://github.com/fabriziocacicia/my-firefly/issues/82)
*   **Ideation:** [people-and-shared-subscriptions.md](../ideas/people-and-shared-subscriptions.md)
*   **Module ID:** `people` *(Phase 0 Capability Map: `people → shared-subscriptions`)*

--------------------------------------------------------------------------------

## 1. Objective & Scope

`AccountRole.PERSON` currently exists only on `AccountMetadata` for Firefly III **expense accounts**. In real Firefly III usage, however, most peers/friends do not have an expense account at all (or only have one alongside other account types):

- Shared expenses and IOU debts live on **liability accounts** (`debt` type, e.g., `IOU Davide Lauricella`, `IOU Enrico Casella`, `IOU Enrico Casella USD`).
- Purchase-for-others margins live on **revenue accounts** (e.g., `Margins Martina Puccio`, `Margins: Christian Colletti`).
- Direct payments/transfers to or from a person can involve an **expense account** (e.g., `Martina Puccio`).
- A single person can have multiple accounts of the same Firefly type across different currencies (e.g., `EUR` and `USD`).

Without a first-class `Person` entity linking these accounts together, downstream workflows—starting with shared subscriptions (`#2`), subscription history & recurrences (`#79`), purchase-for-others margins (`#80`), and loans (`#82`)—cannot reliably resolve a person's `IOU` liability or `Margins` revenue account.

### Goals (V1)

1. **First-Class `Person` Entity:** Store local `Person` records (`display_name`, `normalized_name`, `notes`) linked to Firefly III `expense`, `liabilities` (`IOU`), and `revenue` (`Margins`) accounts, while keeping **Firefly III as the single source of truth** for account names, active status, currencies, and balances.
2. **Strict Multi-Currency Uniqueness Invariants:**
   - Each `firefly_account_id` can belong to **at most one** `Person`.
   - Each `Person` can hold **at most one** linked Firefly account per `(account_type, currency_code)` across all three types (`expense`, `liability`, `revenue`).
   - A Firefly liability linked to `RefundAccountMapping` cannot be linked to a `Person` (and vice versa), returning `409 Conflict`.
3. **Bidirectional Coherence with `AccountMetadata(role=person)`:** Linking/unlinking an expense account to a `Person` keeps `AccountMetadata.role` synchronized, and `AccountClassificationModal` lets users attach an existing `Person` or create a new one on the fly via `PersonCombobox`.
4. **`People` Tab & Smart Suggest:** Add a `People` tab in `Accounts & Chains` for manual CRUD management plus a live read-only **Smart Suggest** workflow that groups unlinked Firefly `IOU ...`, `Margins ...`, and `Expense` accounts by normalized person name for one-click review and confirmation.
5. **Internal Module Boundary Contract:** Expose clean service helpers in `backend/app/services/people.py` so `shared-subscriptions` (`#2`) and future modules (`#79`, `#80`, `#82`) resolve a person's account by `(person_id, account_type, currency_code)` without touching internal table logic.

### Out of Scope (Deferred / V2 Backlog)

- **Shared Subscriptions & Quick Workflows (`#2`):** Configuration and monthly execution for Spotify and iCloud+ belong to the downstream `shared-subscriptions` module (PR 2).
- **Dedicated `Subscriptions` Page, Recurrences & Historical Recognition (`#79`):** Including reconciliation of past `0.01 €` rounding deltas recorded on `Margins` accounts.
- **Operational `Margins` & Loan/IOU Settlement Workflows (`#80`, `#82`):** `people` prepares the multi-currency account links; operational transactions against `Margins` and IOU settlements are deferred.
- **Creating Firefly Accounts or Shadowing Balances:** Users continue creating Firefly III accounts directly in Firefly; the companion app never duplicates Firefly balances or account names as source of truth.
- **General Non-Person Liability/Revenue Classification Tabs:** Arbitrary non-person liabilities/revenues are not given separate classification modals in V1.

--------------------------------------------------------------------------------

## 2. Critical User Journeys (CUJs)

### CUJ 1: Discover and Confirm People via Smart Suggest (`Accounts & Chains → People`)
*   **Given:** Firefly III already holds `IOU <Name>`, `Margins <Name>`, and/or `<Name>` expense accounts across one or more currencies (`EUR`, `USD`).
*   **When:** The user opens `Accounts & Chains → People` and clicks **Smart Suggest from Firefly**.
*   **Then:** The backend scans live Firefly `expense`, `liabilities`, and `revenue` accounts read-only, excludes accounts already linked to a `Person` or `RefundAccountMapping`, and proposes:
    1. **Attach to existing `Person`** cards (e.g., an unlinked `IOU Enrico Casella USD` or `Margins Enrico Casella` matching existing `Enrico Casella`), and
    2. **Create new `Person`** cards grouping matching accounts by normalized name.
    The user can edit the proposed `display_name`, toggle individual account checkboxes, see any `(account_type, currency_code)` slot conflicts marked clearly (unchecked by default), and confirm to persist selected people and links atomically.

### CUJ 2: Manual CRUD & Multi-Currency Account Linking in `People` Tab
*   **Given:** The user is in `Accounts & Chains → People`.
*   **When:** The user creates a `Person` or opens **Edit** on an existing `Person` (`PersonFormModal`), enters/updates `display_name` and `notes`, and links or unlinks Firefly `Expense`, `Liability (IOU)`, and `Revenue (Margins)` accounts.
*   **Then:**
    - Account pickers filter out accounts already owned by another `Person` or `RefundAccountMapping`, display currency badges (`EUR`, `USD`, ...), and warn/prevent selecting a second account for an already-occupied `(account_type, currency_code)` slot.
    - Trying to violate uniqueness via API returns `409 Conflict` with a clear error message.
    - Linking an expense account automatically sets `AccountMetadata.role = person`.

### CUJ 3: Classify an Expense Account as `Person` via `AccountClassificationModal`
*   **Given:** The user is in `Accounts & Chains → Expense Accounts` and clicks **Edit** on an expense account (e.g., `Martina Puccio`).
*   **When:** The user selects role **Person**, uses `PersonCombobox` to either pick an existing `Person` or choose **+ Create new person** (pre-filled with the account name when typed/unlinked), and saves.
*   **Then:** `AccountMetadata.role` is saved as `person`, the `Person` is created if new, `PersonAccountLink(account_type="expense")` is persisted with the live Firefly currency, and the expense account row/card shows a badge with the linked `Person` name. Switching the role later away from `person` automatically removes the expense `PersonAccountLink` without deleting the `Person` or its other `IOU`/`Margins` links.

### CUJ 4: Delete a `Person` Safely
*   **Given:** A `Person` exists with linked `Expense`, `Liability`, and `Revenue` accounts.
*   **When:** The user clicks **Delete** in `People` and confirms.
*   **Then:** The `Person` and all its `PersonAccountLink` rows are deleted locally, any expense account whose `AccountMetadata.role == person` was linked to that `Person` is reset to `AccountRole.UNCLASSIFIED`, and Firefly III accounts/transactions remain completely untouched.

### CUJ 5: Legacy `AccountMetadata(role=person)` Preservation
*   **Given:** Existing rows in `account_metadata` already have `role = "person"` from before migration `0022`.
*   **When:** The user views `Expense Accounts` or opens `AccountClassificationModal` / `Smart Suggest`.
*   **Then:** Those accounts continue resolving as `role = "person"` with `person_id = null` (`Person (unlinked)` badge), appear as candidates in Smart Suggest, and can be linked at any time without data loss.

--------------------------------------------------------------------------------

## 3. Data Model & Alembic Migration (`0022_people_and_account_links`)

All SQLModel models live in `backend/app/models/person.py` and are re-exported in `backend/app/models/__init__.py` (so Alembic `env.py` discovers metadata automatically).

### 3.1 `PersonAccountType` Enum & TypeDecorator

```python
class PersonAccountType(str, Enum):
    EXPENSE = "expense"
    LIABILITY = "liability"
    REVENUE = "revenue"
```

- `PersonAccountTypeDecorator(sa.TypeDecorator)`: stores lowercase `VARCHAR(16)` (`"expense" | "liability" | "revenue"`), deserializing case-insensitively and raising `ValueError` on invalid values.

### 3.2 `person` Table (`Person`)

| Column | Type | Constraints / Notes |
| :--- | :--- | :--- |
| `id` | `INTEGER` | PK, autoincrement |
| `display_name` | `VARCHAR` | `NOT NULL`, trimmed non-empty string |
| `normalized_name` | `VARCHAR` | `NOT NULL`, `UNIQUE`, indexed (`" ".join(display_name.strip().lower().split())`) |
| `notes` | `TEXT` | Nullable |
| `created_at` | `DATETIME` | UTC default |
| `updated_at` | `DATETIME` | UTC default, updated on mutation |

- `normalized_name` enforces case-insensitive and whitespace-collapsed uniqueness across SQLite without collation quirks (so `"Martina Puccio"` and `"martina  puccio"` collide cleanly with `409 Conflict`).

### 3.3 `person_account_link` Table (`PersonAccountLink`)

| Column | Type | Constraints / Notes |
| :--- | :--- | :--- |
| `firefly_account_id` | `INTEGER` | **PK** — enforces global 1-to-1 ownership (max 1 `Person` per Firefly account) |
| `person_id` | `INTEGER` | `FK -> person.id` (`ON DELETE CASCADE`), `NOT NULL`, indexed |
| `account_type` | `VARCHAR(16)` | `PersonAccountTypeDecorator`, `NOT NULL`, indexed |
| `currency_code` | `VARCHAR(16)` | `NOT NULL`, uppercase ISO code (e.g. `"EUR"`, `"USD"`) |
| `created_at` | `DATETIME` | UTC default |
| `updated_at` | `DATETIME` | UTC default |

**Unique Constraint / Index:**
- `uq_person_account_link_type_currency` (`UNIQUE INDEX` on `person_account_link (person_id, account_type, currency_code)`): enforces **at most one account per `(person, account_type, currency_code)`** across all three types.
- `Person.account_links`: SQLModel `Relationship(back_populates="person", cascade_delete=True)` with `sa_relationship_kwargs={"cascade": "all, delete-orphan"}`.

### 3.4 Alembic Migration (`0022_people_and_account_links.py`)

- `revision = "0022_people_and_account_links"`
- `down_revision = "0021_unique_music_store_provider"`
- Guarded idempotently with `sa.inspect(bind).get_table_names()` / `get_indexes()`, creating `person`, `ix_person_normalized_name`, `person_account_link`, `ix_person_account_link_person_id`, `ix_person_account_link_account_type`, and `uq_person_account_link_type_currency`.
- `downgrade()` drops `person_account_link` then `person` if present.

--------------------------------------------------------------------------------

## 4. Firefly III Integration, Currency Normalization & Sync Invariants

### 4.1 Live Currency Resolution & Normalization

Firefly III is the authority for an account's `currency_code` and `type`:

1. When linking a `firefly_account_id` of expected `PersonAccountType`:
   - Map `PersonAccountType.EXPENSE -> "expense"`, `LIABILITY -> "liabilities"`, `REVENUE -> "revenue"`.
   - Call `firefly_client.get_account_by_id(firefly_account_id, expected_type=...)` (returns `None` on 404 or mismatched type → API returns `404 Not Found`; HTTP transport errors → `502 Bad Gateway`).
   - Extract `raw_currency = attributes.get("currency_code")`.
   - Normalize `raw_currency.strip().upper()` if non-empty.
   - **Fallback when null/empty:** call cached `firefly_client.get_default_currency_code()` (`GET /api/v1/currencies/default`, cached in `FireflyClient` with TTL), falling back to `"EUR"` if Firefly returns no code or omits the field.
2. Store the normalized uppercase `currency_code` on `PersonAccountLink` so the `(person_id, account_type, currency_code)` unique index always operates on canonical ISO codes.

### 4.2 Additive Firefly Router Updates (`backend/app/api/v1/firefly.py`)

Keep all existing callers working without breaking changes while exposing `currency_code` and `person_id`/`person_name` for `PeopleTab` and pickers:

- `FireflyExpenseAccount`: add `currency_code: Optional[str] = None`, `person_id: Optional[int] = None`, `person_name: Optional[str] = None` (populated in `list_expense_accounts` and `get_expense_account`).
- `FireflyLiabilityAccount`: add `currency_code: Optional[str] = None`, `liability_type: Optional[str] = None`, `current_balance: Optional[str] = None`, `person_id: Optional[int] = None`, `person_name: Optional[str] = None` (populated in `list_liability_accounts`).
- `FireflyRevenueAccountBrief`: add `active: bool = True`, `currency_code: Optional[str] = None`, `person_id: Optional[int] = None`, `person_name: Optional[str] = None`. Add query param `include_inactive: bool = False` on `GET /api/v1/firefly/revenue-accounts` (default `False` preserves `AssetAccountConfigModal` / `VoucherRechargeModal` behavior; `PeopleTab` passes `include_inactive=true` so linked inactive accounts still resolve).

### 4.3 Mutual Exclusion with `RefundAccountMapping`

A Firefly liability account cannot simultaneously represent a store refund clearing account and a `Person` IOU:

- **Linking in `people.py`:** when `account_type == LIABILITY`, reject with `409 Conflict` (`"Liability account is already associated with a store refund mapping"`) if `session.get(RefundAccountMapping, firefly_account_id)` exists.
- **Creating in `accounts.py` (`POST /api/v1/accounts/refund-mappings`):** reject with `409 Conflict` (`"Liability account is already linked to a person"`) if `session.get(PersonAccountLink, payload.liability_account_id)` exists.

### 4.4 Bidirectional Coherence with `AccountMetadata(role=person)`

- **Linking an `expense` account via `/people`:**
  - Upsert `AccountMetadata` for `firefly_account_id`: set `role = AccountRole.PERSON`, clear `company_id = None`, `category = None`, `business_types = []`, `music_store_provider = None`, update `updated_at`.
  - If `firefly_account_id` is already linked to *another* `Person`, return `409 Conflict`.
- **Unlinking an `expense` account via `DELETE /api/v1/people/{person_id}/accounts/{firefly_account_id}`:**
  - Delete the `PersonAccountLink` row.
  - If `AccountMetadata(firefly_account_id)` exists with `role == AccountRole.PERSON`, reset `role = AccountRole.UNCLASSIFIED` and `updated_at`.
- **Deleting a `Person` via `DELETE /api/v1/people/{person_id}`:**
  - Before deleting `Person` (cascading `PersonAccountLink`), find all its linked `expense` account IDs and reset any `AccountMetadata` row with `role == AccountRole.PERSON` to `AccountRole.UNCLASSIFIED`.
- **Updating classification via `PUT /api/v1/accounts/{account_id}/metadata`:**
  - Extend `AccountMetadataUpdate` with `person_id: Optional[int] = None`.
  - Extend `ResolvedAccountClassification` and `AccountMetadataResponse` with `person_id: Optional[int] = None` and `person_name: Optional[str] = None` (resolved when `role == AccountRole.PERSON` and an expense `PersonAccountLink` exists).
  - **When `role != AccountRole.PERSON`:** delete any `PersonAccountLink` where `firefly_account_id == account_id` and `account_type == PersonAccountType.EXPENSE` in the same commit.
  - **When `role == AccountRole.PERSON`:**
    - If `"person_id" in payload.model_fields_set` and `payload.person_id is not None`: validate `Person` exists (`404`), validate Firefly expense account & live currency (`404`/`502`), verify `(person_id, "expense", currency_code)` is not held by a different `firefly_account_id` (`409`), and upsert/reassign the `PersonAccountLink` for `account_id` in the same commit.
    - If `"person_id" in payload.model_fields_set` and `payload.person_id is None`: remove any existing expense `PersonAccountLink` for `account_id` while keeping `AccountMetadata.role = PERSON` (`unlinked person`).
    - If `"person_id"` is omitted from the payload (backwards-compatible caller): keep any existing `PersonAccountLink` untouched.

--------------------------------------------------------------------------------

## 5. Smart Suggest Heuristic (`GET /api/v1/people/suggestions`)

Smart Suggest is **100% read-only** and creates nothing until the user explicitly confirms in the UI.

1. **Parallel Firefly Fetch:** Fetch `expense`, `liabilities`, and `revenue` accounts in parallel via `asyncio.gather` (`502` on Firefly error).
2. **Pre-filter Exclusions:**
   - Skip any `firefly_account_id` already present in `person_account_link` or `refund_account_mapping`.
   - Skip inactive Firefly accounts (`active == False`).
3. **Candidate Selection by Account Type:**
   - **Liabilities:** Include only when `liability_type != "loan"`, name (trimmed, case-insensitive) starts with `"iou "` (or `"iou:"`), and does **not** start with `"refund"`.
   - **Revenues:** Include only when name (trimmed, case-insensitive) starts with `"margins "` or `"margins:"`.
   - **Expenses:** Exclude accounts whose `AccountMetadata.role` (or `CompanyAccountLink`) is `chain`, `local_business`, `physical_store`, `independent`, `ecommerce`, `service`, or `music_store`. Include an expense account only if **either**:
     - its `AccountMetadata.role == AccountRole.PERSON`, **or**
     - its normalized candidate name matches an existing `Person.normalized_name` or matches at least one `IOU` / `Margins` candidate group discovered in this scan.
     *(This prevents random unclassified store expense accounts from flooding suggestions.)*
4. **Name Extraction & Normalization (`extract_person_candidate_name`):**
   - Strip leading prefix (`IOU `, `IOU:`, `Margins:`, `Margins `) case-insensitively.
   - Strip trailing currency token if present (e.g., `"Enrico Casella USD"` → `"Enrico Casella"` when the trailing 3-letter uppercase token matches `currency_code` or a known uppercase currency suffix separated by space).
   - Collapse internal whitespace and trim punctuation (`:`, `-`).
   - Compute `normalized_name = cleaned.lower()`.
5. **Grouping & Conflict Detection:**
   - If `normalized_name` matches an existing `Person` in SQLite → `mode = "attach_existing"`, `existing_person_id = person.id`, `suggested_name = person.display_name`.
   - Otherwise → `mode = "create_new"`, `existing_person_id = None`, `suggested_name =` best title-cased display name from candidates (preferring Expense name, then `IOU`-stripped name, then `Margins`-stripped name).
   - Within each suggestion's `accounts[]`: check `(account_type, currency_code)` against both the existing `Person`'s occupied slots (for `attach_existing`) and duplicate candidates in the same group (e.g., two unlinked EUR liabilities matching the same name).
   - Mark the first clean candidate per `(account_type, currency_code)` with `slot_conflict = False, selected_by_default = True`; mark colliding candidates with `slot_conflict = True, selected_by_default = False, conflict_reason = "..."`.
   - Sort suggestions: `attach_existing` first (alphabetical), then `create_new` (alphabetical).

--------------------------------------------------------------------------------

## 6. Backend API & Internal Boundary Contract

Router file: `backend/app/api/v1/people.py`, registered in `backend/app/api/router.py`, with prefix `/people` (mounted under `/api/v1/people`).

### 6.1 Endpoints

| Method & Path | Purpose | Responses |
| :--- | :--- | :--- |
| `GET /api/v1/people` | List all `Person` rows with linked accounts enriched live from Firefly III (falls back gracefully with `firefly_enriched=false`, `account_name=null`, `active=null` if Firefly is unreachable) | `200` |
| `GET /api/v1/people/suggestions` | Compute live Smart Suggest groups from unlinked Firefly accounts | `200`, `502` |
| `GET /api/v1/people/{person_id}` | Get single `Person` with live-enriched linked accounts | `200`, `404` |
| `POST /api/v1/people` | Create `Person` (`display_name`, optional `notes`, optional `accounts: [{firefly_account_id, account_type}]` linked atomically) | `201`, `400`, `404`, `409`, `502` |
| `PATCH /api/v1/people/{person_id}` | Update `display_name` and/or `notes` | `200`, `400`, `404`, `409` |
| `DELETE /api/v1/people/{person_id}` | Delete `Person` locally, cascade links, reset linked `AccountMetadata(role=person)` to `unclassified` | `204`, `404` |
| `POST /api/v1/people/{person_id}/accounts` | Link one Firefly account (`{firefly_account_id, account_type}`) after live Firefly validation & currency normalization | `201`, `404`, `409`, `502` |
| `POST /api/v1/people/{person_id}/accounts/bulk` | Atomically link multiple accounts (used by Smart Suggest `attach_existing`) | `201`, `400`, `404`, `409`, `502` |
| `DELETE /api/v1/people/{person_id}/accounts/{firefly_account_id}` | Unlink one Firefly account; reset `AccountMetadata` to `unclassified` if it was `expense` with `role=person` | `204`, `404` |

*(Route ordering note: define `/people/suggestions` before `/people/{person_id}` in FastAPI.)*

### 6.2 Response Shapes

```python
class PersonAccountLinkRead(BaseModel):
    firefly_account_id: int
    account_type: PersonAccountType
    currency_code: str
    account_name: Optional[str] = None
    active: Optional[bool] = None
    current_balance: Optional[str] = None
    created_at: datetime

class PersonRead(BaseModel):
    id: int
    display_name: str
    notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    firefly_enriched: bool = True
    accounts: List[PersonAccountLinkRead] = []
```

### 6.3 Internal Service Boundary (`backend/app/services/people.py`)

Downstream modules (`shared-subscriptions` in `#2`, `#79`, `#80`, `#82`) import helpers from `app.services.people` instead of querying `person_account_link` directly:

- `normalize_person_name(name: str) -> str`
- `normalize_currency_code(raw: Optional[str], default_currency: str = "EUR") -> str`
- `get_person_account_for_currency(session: Session, person_id: int, account_type: PersonAccountType, currency_code: str = "EUR") -> Optional[PersonAccountLink]`
- `list_people_with_account_type(session: Session, account_type: PersonAccountType, currency_code: str = "EUR") -> list[tuple[Person, PersonAccountLink]]`

--------------------------------------------------------------------------------

## 7. Frontend Architecture & UX

### 7.1 `Accounts & Chains` Navigation (`AccountsAndChainsPage.tsx`)

- Add a 5th tab **`People ({people.length})`** (`activeTab === 'people'`, `Users` icon) alongside `Expense Accounts`, `Chains`, `Asset Accounts`, and `Refund Accounts`.
- Load `api.people.list()` in `loadData()` using `Promise.allSettled` alongside existing calls so `AccountClassificationModal` and `PeopleTab` share fresh state.

### 7.2 `PeopleTab.tsx`, `PersonFormModal.tsx`, `SmartSuggestPeopleModal.tsx`

- **`PeopleTab.tsx`:**
  - Header with search input (filters by `display_name` or linked account name/currency), **+ New Person** button, and **Smart Suggest from Firefly** button.
  - Person cards/rows showing `display_name`, optional `notes`, and grouped account badges per type (`Expense`, `IOU`, `Margins`) with `currency_code` pill (`EUR`, `USD`, ...), plus inactive/missing-in-Firefly visual indicator when `active === false` or `account_name === null`.
  - **Edit** and **Delete** (inline or modal confirmation clarifying Firefly III is not deleted) actions per person.
- **`PersonFormModal.tsx`:**
  - Create or edit a `Person` (`display_name`, `notes`).
  - Manage linked accounts grouped in 3 sections (`Expense Accounts`, `IOU Liability Accounts`, `Margins Revenue Accounts`):
    - Add account picker filters available Firefly accounts (unlinked to other people and not in `RefundAccountMapping`).
    - If a currency slot `(account_type, currency_code)` is already filled on this person, disable conflicting accounts with a tooltip/label (e.g., `"EUR slot already assigned"`), while allowing accounts in a different currency (e.g., `USD`).
    - Unlink button per existing chip.
- **`SmartSuggestPeopleModal.tsx`:**
  - Calls `GET /api/v1/people/suggestions` on open.
  - Separates **Attach to Existing People** and **Create New People**.
  - Each card has editable `display_name` (for `create_new`), per-account checkboxes (`Expense` / `IOU` / `Margins` + `currency_code`), conflict badges (unchecked by default when `slot_conflict` is true, blocking re-check unless the conflicting sibling is unchecked), and a card-level skip toggle or **Confirm Selected**.
  - Commits via `POST /api/v1/people/{id}/accounts/bulk` (for existing) and `POST /api/v1/people` (for new) with clear progress and error reporting.

### 7.3 `PersonCombobox.tsx` & `AccountClassificationModal.tsx` Integration

- **`PersonCombobox.tsx`:** Accessible type-ahead combobox modeled directly on `CompanyCombobox.tsx`, offering:
  - `(Unlinked person)` option (`personId: null, isNew: false`),
  - Existing `Person` options matching search (showing existing currency badges for `expense` accounts, flagging if the current account's `currency_code` already has an expense account on that person),
  - `+ Create new person "<typed>"` option (`isNew: true`).
- **`AccountClassificationModal.tsx`:**
  - When `modalRole === 'person'`, render `PersonCombobox` (defaulting to current `account.person_id`, or `initialNewName = account.name` when unlinked, with quick clear to keep `"Unlinked person"`).
  - On submit with `modalRole === 'person'`: if `isNew`, create `Person` first via `api.people.create(...)` (handling `409` if name exists), then pass `person_id` to `api.accounts.updateMetadata(account.id, { role: 'person', person_id })`.
- **`AccountsGridView.tsx` & `AccountsTableView.tsx` (rendered by `ExpenseAccountsTab.tsx`):**
  - Show linked `person_name` badge on `role === 'person'` accounts (e.g., `Person · Martina Puccio`), or `Person (unlinked)` when `person_id == null`.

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
    models/person.py                     # Person, PersonAccountLink, PersonAccountType
    models/__init__.py                   # Export Person models
    services/people.py                   # Validation, currency normalization, Smart Suggest, boundary helpers
    services/classification.py           # Include person_id / person_name in ResolvedAccountClassification
    services/firefly.py                  # Add get_default_currency_code()
    api/v1/people.py                     # /api/v1/people CRUD, links & suggestions endpoints
    api/v1/accounts.py                   # Bidirectional person_id handling + RefundAccountMapping mutual exclusion
    api/v1/firefly.py                    # Expose currency_code, person_id, person_name on account directories
    api/router.py                        # Register people.router
  migrations/versions/
    0022_people_and_account_links.py     # Create person & person_account_link tables + constraints
  tests/
    test_people.py                       # Service, API, currency uniqueness, Smart Suggest, sync invariants
    test_account_classification.py       # Extend with person_id classification tests
    test_refund_accounts.py              # Extend with PersonAccountLink mutual exclusion tests
    test_canonical_schema_migration.py   # Extend with 0022 migration upgrade/downgrade tests
frontend/
  src/
    types/index.ts                       # Person, PersonAccountLink, PersonSuggestion types + account fields
    api/client.ts                        # api.people.* client methods
    pages/AccountsAndChainsPage.tsx      # People tab & state wiring
    components/
      common/PersonCombobox.tsx          # Search-or-create Person combobox
      accounts/
        PeopleTab.tsx                    # People directory UI
        PersonFormModal.tsx              # Create/edit Person + multi-currency links
        SmartSuggestPeopleModal.tsx      # Review & confirm Firefly Smart Suggest groups
        AccountClassificationModal.tsx   # PersonCombobox integration
        AccountsGridView.tsx             # Display linked person_name badge
        AccountsTableView.tsx            # Display linked person_name badge
        PeopleTab.test.tsx               # Frontend PeopleTab, PersonFormModal & SmartSuggest tests
        AccountClassificationModal.test.tsx # Extend with PersonCombobox integration tests
```

### 8.3 Code Style Example

```python
async def resolve_firefly_account_currency(
    firefly_account_id: int,
    account_type: PersonAccountType,
) -> tuple[dict[str, Any], str]:
    """Validate Firefly account type and normalize its currency code."""
    expected_type = FIREFLY_TYPE_BY_PERSON_TYPE[account_type]
    account = await firefly_client.get_account_by_id(
        firefly_account_id, expected_type=expected_type
    )
    if account is None:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly {expected_type} account #{firefly_account_id} not found",
        )
    attrs = account.get("attributes", {})
    raw_currency = attrs.get("currency_code")
    if raw_currency and str(raw_currency).strip():
        return account, str(raw_currency).strip().upper()
    default_currency = await firefly_client.get_default_currency_code()
    return account, normalize_currency_code(raw_currency, default_currency)
```

### 8.4 Testing Strategy

- **Backend (`uv run pytest`):**
  - `test_people.py`: SQLite model constraints (`normalized_name` uniqueness, `firefly_account_id` PK uniqueness, `(person_id, account_type, currency_code)` multi-currency uniqueness allowing `EUR` + `USD` while rejecting duplicate `EUR` on the same type), `resolve_firefly_account_currency` fallback when `currency_code` is `None`, bidirectional `AccountMetadata(role=person)` synchronization, `Person` deletion resetting linked `AccountMetadata` to `unclassified`, `RefundAccountMapping` mutual exclusion in both directions, Smart Suggest grouping/suffix stripping/conflict flagging, and graceful `GET /api/v1/people` behavior when Firefly is unreachable.
  - `test_account_classification.py` & `test_refund_accounts.py`: `PUT /api/v1/accounts/{id}/metadata` with `role="person"` (explicit `person_id`, explicit `person_id=None`, omitted `person_id`, switching away from `person` unlinking the expense link) and mutual exclusion with `RefundAccountMapping`.
  - `test_canonical_schema_migration.py`: migration `0022_people_and_account_links` upgrade/downgrade verification.
- **Frontend (`bun test` + `bun --bun run build`):**
  - `PeopleTab.test.tsx`: renders people with grouped `Expense`/`IOU`/`Margins` currency chips, blocks conflicting currency slot selection in `PersonFormModal`, and confirms Smart Suggest groups cleanly.
  - `AccountClassificationModal.test.tsx`: verifies `PersonCombobox` creating/attaching a `Person` when classifying an expense account as `person` and unlinking when switching away.

### 8.5 Boundaries

- **Always:** Validate Firefly account existence and `currency_code` live before creating a `PersonAccountLink`; enforce uniqueness at both service and SQLite constraint levels; run full backend and frontend test suites plus `check_version_sync.py` and `release_changelog.py extract`; update `CHANGELOG.md` under `## [Unreleased]`.
- **Ask first:** Changing the schema or uniqueness invariants of `person` / `person_account_link`, modifying existing `RefundAccountMapping` behavior beyond mutual exclusion, or adding any write calls to Firefly III (none are needed in Module 1).
- **Never:** Mutate, create, or delete accounts/transactions in Firefly III from the `people` module; shadow Firefly account names or balances as local authoritative columns; commit `tasks/` or `docs/intent/`; manually edit version numbers in `pyproject.toml`, `uv.lock`, or `package.json`.

--------------------------------------------------------------------------------

## 9. Success Criteria & Open Questions

### Success Criteria

- [x] Migration `0022_people_and_account_links` upgrades and downgrades cleanly on SQLite.
- [x] A `Person` can link up to one `expense`, one `liability` (`IOU`), and one `revenue` (`Margins`) account **per currency** (e.g., `IOU Enrico Casella` in `EUR` + `IOU Enrico Casella USD` in `USD` succeed; a second `EUR` `liability` on the same person returns `409 Conflict`).
- [x] Linking the same `firefly_account_id` to two people or linking a `RefundAccountMapping` liability to a `Person` returns `409 Conflict`.
- [x] `GET /api/v1/people/suggestions` groups unlinked `IOU ...`, `Margins ...`, and matching/person-role `Expense` accounts read-only without mutating Firefly or local DB until confirmed.
- [x] `AccountClassificationModal` allows selecting or creating a `Person` when classifying an expense account as `person`, and switching role away from `person` unlinks the expense `PersonAccountLink`.
- [x] Deleting a `Person` removes only local records, reverts linked `AccountMetadata(role=person)` rows to `unclassified`, and leaves Firefly III untouched.
- [x] `backend/app/services/people.py` exposes `get_person_account_for_currency` and `list_people_with_account_type` ready for Module 2 (`shared-subscriptions`, `#2`).
- [x] All backend (`uv run pytest`), frontend (`bun test`, `bun --bun run build`), version sync, and changelog checks pass.

### Open Questions

- Nessuna domanda bloccante aperta: se emerge un caso particolare su prefissi personalizzati oltre `IOU ` / `Margins ` / `Margins:` in Smart Suggest o sul comportamento di default in `PersonCombobox`, possiamo rifinirlo prima di approvare questa Spec.

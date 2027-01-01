from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import date, datetime, time as dt_time, timezone
from typing import Any, Literal, Optional, Sequence

import httpx2
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.models.person import Person, PersonAccountType
from app.models.shared_subscription import SharedSubscription, SharedSubscriptionMember
from app.services.firefly import firefly_client
from app.services.people import (
    get_people_accounts_for_currency,
    normalize_currency_code,
)
from app.services.vouchers import to_cents

from app.services.shared_subscription_planner import (
    ITALIAN_MONTHS,
    ParticipantShare,
    PlannedSplit,
    PlannedTransactionGroup,
    PlannerWarning,
    clean_optional_category,
    compute_weighted_cents_shares,
    format_subscription_title,
    plan_mixed_payment,
    sanitize_tags,
)

logger = logging.getLogger(__name__)

BUILTIN_SUBSCRIPTION_SLOTS: tuple[dict[str, Any], ...] = (
    {
        "slug": "spotify",
        "display_name": "Spotify",
        "title_template": "Abbonamento Spotify {month} {year}",
        "default_month_offset": 0,
        "supports_mixed_credit": False,
        "max_participants": 6,
    },
    {
        "slug": "icloud",
        "display_name": "iCloud+",
        "title_template": "Abbonamento iCloud+ {month} {year}",
        "default_month_offset": 1,
        "supports_mixed_credit": True,
        "max_participants": 6,
    },
)

_SLOT_SORT_ORDER = {"spotify": 0, "icloud": 1}
_SLOT_MAX_PARTICIPANTS: dict[str, int] = {
    slot["slug"]: int(slot["max_participants"])
    for slot in BUILTIN_SUBSCRIPTION_SLOTS
    if slot.get("max_participants") is not None
}


def get_max_participants_for_slug(slug: str) -> Optional[int]:
    """Return the maximum allowed total participants (You + shared members) for a slot, or None."""
    return _SLOT_MAX_PARTICIPANTS.get(slug.strip().lower())


def _attrs(obj: Any) -> dict[str, Any]:
    """Safely extract Firefly object attributes dict, handling null/non-dict values."""
    if isinstance(obj, dict):
        attrs = obj.get("attributes")
        if isinstance(attrs, dict):
            return attrs
    return {}


def _load_all_subscriptions(session: Session) -> list[SharedSubscription]:
    rows = session.exec(
        select(SharedSubscription).options(
            selectinload(SharedSubscription.members).selectinload(
                SharedSubscriptionMember.person
            )
        )
    ).all()
    return sorted(rows, key=lambda s: (_SLOT_SORT_ORDER.get(s.slug, 99), s.slug))


def ensure_builtin_subscriptions(session: Session) -> list[SharedSubscription]:
    """Idempotently seed V1 unconfigured built-in slots (spotify, icloud) on first access."""
    existing = _load_all_subscriptions(session)
    existing_slugs = {sub.slug for sub in existing}
    missing = [slot for slot in BUILTIN_SUBSCRIPTION_SLOTS if slot["slug"] not in existing_slugs]
    if not missing:
        return existing

    now = datetime.now(timezone.utc)
    for slot in missing:
        session.add(
            SharedSubscription(
                slug=slot["slug"],
                display_name=slot["display_name"],
                title_template=slot["title_template"],
                default_month_offset=slot["default_month_offset"],
                supports_mixed_credit=slot["supports_mixed_credit"],
                currency_code="EUR",
                total_amount_cents=0,
                self_weight=1,
                personal_tags=[],
                member_tags=[],
                created_at=now,
                updated_at=now,
            )
        )
    try:
        session.commit()
    except IntegrityError:
        session.rollback()
    return _load_all_subscriptions(session)


def get_subscription_by_slug(session: Session, slug: str) -> SharedSubscription:
    """Resolve a SharedSubscription by slug after ensuring built-in V1 slots exist."""
    normalized_slug = slug.strip().lower()
    subs = ensure_builtin_subscriptions(session)
    for sub in subs:
        if sub.slug == normalized_slug:
            return sub
    raise HTTPException(
        status_code=404, detail=f"Shared subscription '{slug}' not found"
    )


def _resolve_member_ious(
    session: Session,
    entries: Sequence[tuple[int, int, Optional[Person]]],
    currency_code: str,
    *,
    require_iou_when_zero_weight: bool = False,
) -> list[tuple[Person, int, int]]:
    """Batch-validate Person existence and IOU liability links for weighted members."""
    if not entries:
        return []
    missing_ids = sorted({pid for pid, _, person in entries if person is None})
    fetched_people = (
        {
            p.id: p
            for p in session.exec(select(Person).where(Person.id.in_(missing_ids))).all()
            if p.id is not None
        }
        if missing_ids
        else {}
    )
    iou_target_ids = [
        pid for pid, weight, _ in entries if require_iou_when_zero_weight or weight > 0
    ]
    iou_by_person = get_people_accounts_for_currency(
        session, iou_target_ids, PersonAccountType.LIABILITY, currency_code
    )
    resolved: list[tuple[Person, int, int]] = []
    for pid, weight, preloaded_person in entries:
        person = preloaded_person or fetched_people.get(pid)
        if person is None:
            raise HTTPException(status_code=404, detail=f"Person #{pid} not found")
        if weight == 0 and not require_iou_when_zero_weight:
            continue
        link = iou_by_person.get(pid)
        if link is None:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Person '{person.display_name}' does not have a linked IOU liability "
                    f"account for {currency_code}. Link one in Accounts & Chains → People first."
                ),
            )
        resolved.append((person, weight, link.firefly_account_id))
    return resolved


def _resolve_active_members(
    session: Session,
    sub: SharedSubscription,
    member_overrides: Optional[Sequence[tuple[int, int]]],
) -> list[tuple[Person, int, int]]:
    """Resolve active weighted members using either one-off overrides or saved config."""
    if member_overrides is not None:
        seen_override_ids: set[int] = set()
        entries: list[tuple[int, int, Optional[Person]]] = []
        for person_id, weight in member_overrides:
            if person_id in seen_override_ids:
                raise HTTPException(
                    status_code=400,
                    detail=f"Duplicate member override for person #{person_id}",
                )
            if weight < 0:
                raise HTTPException(
                    status_code=400, detail=f"Member #{person_id} weight cannot be negative"
                )
            seen_override_ids.add(person_id)
            entries.append((person_id, weight, None))
        return _resolve_member_ious(session, entries, sub.currency_code)

    saved_entries = [
        (member.person_id, member.weight, member.person)
        for member in sub.members
        if member.weight > 0
    ]
    return _resolve_member_ious(session, saved_entries, sub.currency_code)


def _resolve_rounding_target(
    sub: SharedSubscription,
    resolved_members: Sequence[tuple[Person, int, int]],
    *,
    effective_self_weight: int,
    rounding_target_person_id: Optional[int],
    use_default_rounding_target: bool,
) -> tuple[Optional[int], str]:
    """Select active recipient person ID (or None for self) and rounding key."""
    if not use_default_rounding_target:
        target_person_id = rounding_target_person_id
    else:
        active_member_ids = {person.id for person, _, _ in resolved_members if person.id is not None}
        target_person_id = sub.default_rounding_target_person_id
        if target_person_id is not None and target_person_id not in active_member_ids:
            target_person_id = None
        if target_person_id is None and effective_self_weight == 0 and resolved_members:
            target_person_id = resolved_members[0][0].id
    rounding_key = f"person:{target_person_id}" if target_person_id is not None else "self"
    return target_person_id, rounding_key


async def _validate_firefly_account(
    account_id: int,
    expected_type: str,
    *,
    expected_currency: Optional[str] = None,
) -> dict[str, Any]:
    try:
        account = await firefly_client.get_account_by_id(
            account_id, expected_type=expected_type
        )
    except (httpx2.HTTPError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to validate Firefly {expected_type} account #{account_id}: {exc}",
        ) from exc
    if account is None:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly {expected_type} account #{account_id} not found",
        )
    if expected_currency:
        raw_currency = _attrs(account).get("currency_code")
        if raw_currency and str(raw_currency).strip():
            acct_currency = str(raw_currency).strip().upper()
            if acct_currency != expected_currency.upper():
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Firefly {expected_type} account #{account_id} uses {acct_currency}, "
                        f"expected {expected_currency.upper()}"
                    ),
                )
    return account


async def _validate_firefly_bill(bill_id: int) -> dict[str, Any]:
    try:
        bill = await firefly_client.get_bill_by_id(bill_id)
    except (httpx2.HTTPError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to validate Firefly bill #{bill_id}: {exc}",
        ) from exc
    if bill is None:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly bill #{bill_id} not found",
        )
    return bill


async def _save_subscription_config_with_preloaded(
    session: Session,
    slug: str,
    *,
    currency_code: str,
    total_amount_cents: int,
    self_weight: int,
    default_rounding_target_person_id: Optional[int],
    personal_expense_account_id: int,
    bill_id: Optional[int],
    credit_asset_account_id: Optional[int],
    personal_category_name: Optional[str],
    member_category_name: Optional[str],
    personal_tags: Sequence[str],
    member_tags: Sequence[str],
    members: Sequence[tuple[int, int]],
) -> tuple[SharedSubscription, dict[str, dict[int, dict[str, Any]]]]:
    """Validate Firefly links, Person IOU liabilities, and persist subscription configuration."""
    sub = get_subscription_by_slug(session, slug)

    normalized_currency = normalize_currency_code(currency_code)
    if normalized_currency != "EUR":
        raise HTTPException(
            status_code=400,
            detail=f"Shared subscriptions currently support EUR only (got {normalized_currency})",
        )
    if total_amount_cents <= 0:
        raise HTTPException(
            status_code=400, detail="total_amount_cents must be greater than 0"
        )
    if self_weight < 1:
        raise HTTPException(status_code=400, detail="self_weight must be at least 1")
    if credit_asset_account_id is not None and not sub.supports_mixed_credit:
        raise HTTPException(
            status_code=400,
            detail=f"{sub.display_name} does not support mixed credit accounts",
        )

    seen_person_ids: set[int] = set()
    member_entries: list[tuple[int, int, Optional[Person]]] = []
    for person_id, weight in members:
        if person_id in seen_person_ids:
            raise HTTPException(
                status_code=400,
                detail=f"Duplicate member person_id #{person_id} in subscription config",
            )
        if weight < 1:
            raise HTTPException(
                status_code=400, detail=f"Member #{person_id} weight must be at least 1"
            )
        seen_person_ids.add(person_id)
        member_entries.append((person_id, weight, None))

    max_participants = get_max_participants_for_slug(sub.slug)
    if max_participants is not None and 1 + len(seen_person_ids) > max_participants:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{sub.display_name} allows at most {max_participants} participants total "
                f"(You + {max_participants - 1} shared members)"
            ),
        )

    if (
        default_rounding_target_person_id is not None
        and default_rounding_target_person_id not in seen_person_ids
    ):
        raise HTTPException(
            status_code=400,
            detail="Default rounding target person must be a configured member of this subscription",
        )

    _resolve_member_ious(
        session, member_entries, normalized_currency, require_iou_when_zero_weight=True
    )

    validation_keys: list[tuple[str, int]] = [("expense", personal_expense_account_id)]
    validations = [
        _validate_firefly_account(
            personal_expense_account_id, "expense", expected_currency=normalized_currency
        )
    ]
    if credit_asset_account_id is not None:
        validation_keys.append(("asset", credit_asset_account_id))
        validations.append(
            _validate_firefly_account(
                credit_asset_account_id, "asset", expected_currency=normalized_currency
            )
        )
    if bill_id is not None:
        validation_keys.append(("bill", bill_id))
        validations.append(_validate_firefly_bill(bill_id))
    validated_objs = await asyncio.gather(*validations)

    preloaded: dict[str, dict[int, dict[str, Any]]] = {
        "expense": {},
        "asset": {},
        "bill": {},
    }
    for (kind, obj_id), obj in zip(validation_keys, validated_objs):
        preloaded[kind][obj_id] = obj

    now = datetime.now(timezone.utc)
    sub.currency_code = normalized_currency
    sub.total_amount_cents = total_amount_cents
    sub.self_weight = self_weight
    sub.default_rounding_target_person_id = default_rounding_target_person_id
    sub.personal_expense_account_id = personal_expense_account_id
    sub.bill_id = bill_id
    sub.credit_asset_account_id = credit_asset_account_id
    sub.personal_category_name = clean_optional_category(personal_category_name)
    sub.member_category_name = clean_optional_category(member_category_name)
    sub.personal_tags = sanitize_tags(personal_tags)
    sub.member_tags = sanitize_tags(member_tags)
    sub.updated_at = now

    sub.members.clear()
    session.add(sub)
    session.flush()

    for idx, (person_id, weight) in enumerate(members):
        session.add(
            SharedSubscriptionMember(
                subscription_id=sub.id,
                person_id=person_id,
                weight=weight,
                sort_order=idx,
                created_at=now,
                updated_at=now,
            )
        )

    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status_code=409,
            detail="Subscription configuration conflicts with existing membership constraints",
        ) from exc

    return get_subscription_by_slug(session, slug), preloaded


async def save_subscription_config(
    session: Session,
    slug: str,
    *,
    currency_code: str,
    total_amount_cents: int,
    self_weight: int,
    default_rounding_target_person_id: Optional[int],
    personal_expense_account_id: int,
    bill_id: Optional[int],
    credit_asset_account_id: Optional[int],
    personal_category_name: Optional[str],
    member_category_name: Optional[str],
    personal_tags: Sequence[str],
    member_tags: Sequence[str],
    members: Sequence[tuple[int, int]],
) -> SharedSubscription:
    """Validate Firefly links, Person IOU liabilities, and persist subscription configuration."""
    sub, _ = await _save_subscription_config_with_preloaded(
        session,
        slug,
        currency_code=currency_code,
        total_amount_cents=total_amount_cents,
        self_weight=self_weight,
        default_rounding_target_person_id=default_rounding_target_person_id,
        personal_expense_account_id=personal_expense_account_id,
        bill_id=bill_id,
        credit_asset_account_id=credit_asset_account_id,
        personal_category_name=personal_category_name,
        member_category_name=member_category_name,
        personal_tags=personal_tags,
        member_tags=member_tags,
        members=members,
    )
    return sub


async def save_subscription_config_and_enrich(
    session: Session,
    slug: str,
    *,
    currency_code: str,
    total_amount_cents: int,
    self_weight: int,
    default_rounding_target_person_id: Optional[int],
    personal_expense_account_id: int,
    bill_id: Optional[int],
    credit_asset_account_id: Optional[int],
    personal_category_name: Optional[str],
    member_category_name: Optional[str],
    personal_tags: Sequence[str],
    member_tags: Sequence[str],
    members: Sequence[tuple[int, int]],
) -> EnrichedSubscriptionData:
    """Save config and enrich it reusing already-validated Firefly expense/credit/bill objects."""
    sub, preloaded = await _save_subscription_config_with_preloaded(
        session,
        slug,
        currency_code=currency_code,
        total_amount_cents=total_amount_cents,
        self_weight=self_weight,
        default_rounding_target_person_id=default_rounding_target_person_id,
        personal_expense_account_id=personal_expense_account_id,
        bill_id=bill_id,
        credit_asset_account_id=credit_asset_account_id,
        personal_category_name=personal_category_name,
        member_category_name=member_category_name,
        personal_tags=personal_tags,
        member_tags=member_tags,
        members=members,
    )
    return await enrich_subscription(session, sub, preloaded_lookups=preloaded)


@dataclass(frozen=True)
class EnrichedMemberSummary:
    person_id: int
    display_name: str
    weight: int
    sort_order: int
    liability_account_id: Optional[int]
    liability_account_name: Optional[str]
    has_valid_liability: bool


@dataclass(frozen=True)
class EnrichedSubscriptionData:
    subscription: SharedSubscription
    max_participants: Optional[int]
    is_configured: bool
    missing_config_reasons: list[str]
    firefly_enriched: bool
    personal_expense_account_name: Optional[str]
    bill_name: Optional[str]
    credit_asset_account_name: Optional[str]
    live_credit_balance_cents: Optional[int]
    last_fallback_asset_account_name: Optional[str]
    members: list[EnrichedMemberSummary]


@dataclass(frozen=True)
class DuplicateMatch:
    transaction_group_id: int
    date: str
    amount: str
    description: str
    source_name: Optional[str]


@dataclass(frozen=True)
class SubscriptionPlanResult:
    subscription: SharedSubscription
    description: str
    charge_timestamp: str
    total_amount_cents: int
    credit_amount_cents: int
    card_amount_cents: int
    unit_ceil_cents: int
    remainder_cents: int
    active_rounding_target_person_id: Optional[int]
    shares: list[ParticipantShare]
    planned_transactions: list[PlannedTransactionGroup]
    warnings: list[PlannerWarning]
    duplicate_matches: list[DuplicateMatch]
    requires_duplicate_confirmation: bool


@dataclass(frozen=True)
class CreatedTransactionSummary:
    role: Literal["credit", "card"]
    firefly_transaction_id: Optional[int]
    source_account_id: int
    source_account_name: str
    total_cents: int
    split_count: int


@dataclass(frozen=True)
class ExecutionResult:
    slug: str
    description: str
    charge_timestamp: str
    total_amount_cents: int
    credit_amount_cents: int
    card_amount_cents: int
    transactions_created: int
    created_transactions: list[CreatedTransactionSummary]
    warnings: list[PlannerWarning]


def _index_firefly_objects(items: Sequence[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    indexed: dict[int, dict[str, Any]] = {}
    for item in items:
        try:
            obj_id = int(item.get("id"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        indexed[obj_id] = item
    return indexed


async def enrich_subscriptions(
    session: Session,
    subscriptions: Sequence[SharedSubscription],
    *,
    preloaded_lookups: Optional[dict[str, dict[int, dict[str, Any]]]] = None,
) -> list[EnrichedSubscriptionData]:
    """Enrich subscriptions read-only with live Firefly III names, Bill, and credit balance."""
    if not subscriptions:
        return []

    lookups: dict[str, dict[int, dict[str, Any]]] = {
        "expense": dict((preloaded_lookups or {}).get("expense", {})),
        "asset": dict((preloaded_lookups or {}).get("asset", {})),
        "liability": dict((preloaded_lookups or {}).get("liability", {})),
        "bill": dict((preloaded_lookups or {}).get("bill", {})),
    }

    # Batch-load member IOU liability links grouped by currency
    person_ids_by_currency: dict[str, set[int]] = {}
    for sub in subscriptions:
        if sub.members:
            bucket = person_ids_by_currency.setdefault(sub.currency_code, set())
            for member in sub.members:
                bucket.add(member.person_id)

    iou_by_currency_and_person: dict[tuple[str, int], Any] = {}
    for currency_code, pids in person_ids_by_currency.items():
        links = get_people_accounts_for_currency(
            session, sorted(pids), PersonAccountType.LIABILITY, currency_code
        )
        for pid, link in links.items():
            iou_by_currency_and_person[(currency_code, pid)] = link

    missing_expense_ids: set[int] = set()
    need_asset = False
    need_bill = False
    need_liability = False
    member_links: dict[tuple[int, int], Any] = {}

    for sub in subscriptions:
        if (
            sub.personal_expense_account_id is not None
            and sub.personal_expense_account_id not in lookups["expense"]
        ):
            missing_expense_ids.add(sub.personal_expense_account_id)
        for asset_id in (sub.credit_asset_account_id, sub.last_fallback_asset_account_id):
            if asset_id is not None and asset_id not in lookups["asset"]:
                need_asset = True
        if sub.bill_id is not None and sub.bill_id not in lookups["bill"]:
            need_bill = True
        for member in sub.members:
            link = iou_by_currency_and_person.get((sub.currency_code, member.person_id))
            member_links[(sub.id or 0, member.person_id)] = link
            if link is not None and link.firefly_account_id not in lookups["liability"]:
                need_liability = True

    sorted_missing_expense_ids = sorted(missing_expense_ids)
    fetch_kinds: list[tuple[str, Optional[int]]] = []
    fetch_coros: list[Any] = []
    for exp_id in sorted_missing_expense_ids:
        fetch_kinds.append(("expense_single", exp_id))
        fetch_coros.append(firefly_client.get_account_by_id(exp_id, expected_type="expense"))
    if need_asset:
        fetch_kinds.append(("asset", None))
        fetch_coros.append(firefly_client.get_all_asset_accounts())
    if need_liability:
        fetch_kinds.append(("liability", None))
        fetch_coros.append(firefly_client.get_all_liability_accounts())
    if need_bill:
        fetch_kinds.append(("bill", None))
        fetch_coros.append(firefly_client.get_all_bills())

    firefly_enriched = True
    if fetch_coros:
        try:
            fetched_results = await asyncio.gather(*fetch_coros)
            for (kind, target_id), result in zip(fetch_kinds, fetched_results):
                if kind == "expense_single":
                    if isinstance(result, dict) and target_id is not None:
                        lookups["expense"][target_id] = result
                elif isinstance(result, list):
                    lookups[kind].update(_index_firefly_objects(result))
        except (httpx2.HTTPError, ValueError, RuntimeError) as exc:
            logger.warning("Failed to enrich shared subscriptions from Firefly: %s", exc)
            firefly_enriched = False

    enriched_list: list[EnrichedSubscriptionData] = []
    for sub in subscriptions:
        missing_reasons: list[str] = []
        if sub.total_amount_cents <= 0:
            missing_reasons.append("Monthly total amount is not configured")
        if sub.personal_expense_account_id is None:
            missing_reasons.append("Personal expense account is not configured")

        exp_obj = (
            lookups["expense"].get(sub.personal_expense_account_id)
            if sub.personal_expense_account_id is not None
            else None
        )
        bill_obj = (
            lookups["bill"].get(sub.bill_id) if sub.bill_id is not None else None
        )
        credit_obj = (
            lookups["asset"].get(sub.credit_asset_account_id)
            if sub.credit_asset_account_id is not None
            else None
        )
        fallback_obj = (
            lookups["asset"].get(sub.last_fallback_asset_account_id)
            if sub.last_fallback_asset_account_id is not None
            else None
        )

        live_credit_balance_cents: Optional[int] = None
        if sub.supports_mixed_credit and credit_obj is not None:
            raw_bal = _attrs(credit_obj).get("current_balance")
            if raw_bal is not None:
                try:
                    live_credit_balance_cents = to_cents(raw_bal)
                except ValueError:
                    live_credit_balance_cents = None

        enriched_members: list[EnrichedMemberSummary] = []
        for member in sub.members:
            person_name = (
                member.person.display_name
                if member.person is not None
                else f"Person #{member.person_id}"
            )
            link = member_links.get((sub.id or 0, member.person_id))
            if link is None:
                missing_reasons.append(
                    f"{person_name} is missing an IOU liability account for {sub.currency_code}"
                )
            liab_obj = (
                lookups["liability"].get(link.firefly_account_id)
                if link is not None
                else None
            )
            enriched_members.append(
                EnrichedMemberSummary(
                    person_id=member.person_id,
                    display_name=person_name,
                    weight=member.weight,
                    sort_order=member.sort_order,
                    liability_account_id=link.firefly_account_id if link is not None else None,
                    liability_account_name=(
                        _attrs(liab_obj).get("name")
                        if liab_obj is not None
                        else None
                    ),
                    has_valid_liability=link is not None,
                )
            )

        enriched_list.append(
            EnrichedSubscriptionData(
                subscription=sub,
                max_participants=get_max_participants_for_slug(sub.slug),
                is_configured=len(missing_reasons) == 0,
                missing_config_reasons=missing_reasons,
                firefly_enriched=firefly_enriched,
                personal_expense_account_name=(
                    _attrs(exp_obj).get("name")
                    if exp_obj is not None
                    else None
                ),
                bill_name=(
                    _attrs(bill_obj).get("name")
                    if bill_obj is not None
                    else None
                ),
                credit_asset_account_name=(
                    _attrs(credit_obj).get("name")
                    if credit_obj is not None
                    else None
                ),
                live_credit_balance_cents=live_credit_balance_cents,
                last_fallback_asset_account_name=(
                    _attrs(fallback_obj).get("name")
                    if fallback_obj is not None
                    else None
                ),
                members=enriched_members,
            )
        )

    return enriched_list


async def enrich_subscription(
    session: Session,
    sub: SharedSubscription,
    *,
    preloaded_lookups: Optional[dict[str, dict[int, dict[str, Any]]]] = None,
) -> EnrichedSubscriptionData:
    """Enrich a single SharedSubscription record."""
    return (await enrich_subscriptions(session, [sub], preloaded_lookups=preloaded_lookups))[0]


async def find_duplicate_transactions(
    description: str,
    *,
    strict: bool = False,
) -> tuple[list[DuplicateMatch], Optional[PlannerWarning]]:
    """
    Search Firefly III for existing transactions matching `description` case-insensitively.
    In non-strict mode (preview), transport/API errors return a non-blocking warning.
    """
    target_lower = description.strip().lower()
    if not target_lower:
        return [], None

    try:
        resp = await firefly_client.search_transactions(
            query=f'description_is:"{description}"',
            page=1,
            limit=25,
        )
    except (httpx2.HTTPError, ValueError, RuntimeError) as exc:
        if strict:
            raise HTTPException(
                status_code=502,
                detail=f"Unable to check Firefly III for duplicate transactions: {exc}",
            ) from exc
        logger.warning("Duplicate check skipped because Firefly search failed: %s", exc)
        return (
            [],
            PlannerWarning(
                code="duplicate_check_unavailable",
                message="Could not check Firefly III for duplicate transactions right now.",
            ),
        )

    raw_items = resp.get("data") if isinstance(resp, dict) else None
    if not isinstance(raw_items, list):
        raw_items = []
    matches: list[DuplicateMatch] = []
    seen_group_ids: set[int] = set()
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        try:
            group_id = int(item.get("id"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if group_id in seen_group_ids:
            continue

        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        group_title = str(attrs.get("group_title") or "").strip()
        splits = attrs.get("transactions") if isinstance(attrs.get("transactions"), list) else []
        exact_hit = group_title.lower() == target_lower or any(
            isinstance(sp, dict)
            and str(sp.get("description") or "").strip().lower() == target_lower
            for sp in splits
        )
        if not exact_hit:
            continue

        total_cents = 0
        first_date = ""
        first_source: Optional[str] = None
        first_desc = group_title or description
        for sp in splits:
            if not isinstance(sp, dict):
                continue
            if not first_date and sp.get("date"):
                first_date = str(sp["date"])
            if first_source is None and sp.get("source_name"):
                first_source = str(sp["source_name"])
            if not group_title and sp.get("description"):
                first_desc = str(sp["description"]).strip()
            try:
                total_cents += to_cents(sp.get("amount"))
            except ValueError:
                pass

        seen_group_ids.add(group_id)
        matches.append(
            DuplicateMatch(
                transaction_group_id=group_id,
                date=first_date,
                amount=f"{total_cents / 100:.2f}",
                description=first_desc,
                source_name=first_source,
            )
        )

    return matches, None


async def _resolve_account_name_best_effort(
    account_id: Optional[int],
    expected_type: str,
    *,
    strict: bool,
    expected_currency: Optional[str] = None,
) -> Optional[str]:
    if account_id is None:
        return None
    if strict:
        account = await _validate_firefly_account(
            account_id, expected_type, expected_currency=expected_currency
        )
        return str(_attrs(account).get("name") or f"Account #{account_id}")
    try:
        account = await firefly_client.get_account_by_id(account_id, expected_type=expected_type)
        if account is not None:
            name = _attrs(account).get("name")
            if name:
                return str(name)
    except (httpx2.HTTPError, ValueError, RuntimeError):
        pass
    return f"Account #{account_id}"


async def build_subscription_execution_plan(
    session: Session,
    slug: str,
    *,
    charge_date: date,
    charge_time: dt_time,
    billing_month: int,
    billing_year: int,
    fallback_asset_account_id: Optional[int],
    credit_amount_cents: int,
    rounding_target_person_id: Optional[int],
    use_default_rounding_target: bool,
    override_total_amount_cents: Optional[int] = None,
    override_self_weight: Optional[int] = None,
    member_overrides: Optional[Sequence[tuple[int, int]]] = None,
    check_duplicates: bool = True,
    strict_duplicates: bool = False,
    strict_sources: bool = False,
) -> SubscriptionPlanResult:
    """Resolve accounts, compute weighted shares and 1–2 TX plan, and check Firefly duplicates."""
    sub = get_subscription_by_slug(session, slug)

    if sub.personal_expense_account_id is None:
        raise HTTPException(
            status_code=400,
            detail=f"{sub.display_name} must be configured before preview or execution",
        )

    total_cents = (
        override_total_amount_cents
        if override_total_amount_cents is not None
        else sub.total_amount_cents
    )
    if total_cents <= 0:
        raise HTTPException(
            status_code=400,
            detail=f"{sub.display_name} total amount must be greater than 0",
        )

    effective_self_weight = (
        override_self_weight if override_self_weight is not None else sub.self_weight
    )
    if effective_self_weight < 0:
        raise HTTPException(status_code=400, detail="self_weight cannot be negative")

    if credit_amount_cents < 0 or credit_amount_cents > total_cents:
        raise HTTPException(
            status_code=400,
            detail=f"credit_amount_cents ({credit_amount_cents}) must be between 0 and {total_cents}",
        )
    if credit_amount_cents > 0 and not sub.supports_mixed_credit:
        raise HTTPException(
            status_code=400,
            detail=f"{sub.display_name} does not support credit payments",
        )

    resolved_members = _resolve_active_members(session, sub, member_overrides)
    max_participants = get_max_participants_for_slug(sub.slug)
    active_participants = (1 if effective_self_weight > 0 else 0) + len(resolved_members)
    if max_participants is not None and active_participants > max_participants:
        raise HTTPException(
            status_code=400,
            detail=(
                f"{sub.display_name} allows at most {max_participants} active participants "
                f"(got {active_participants})"
            ),
        )
    target_person_id, rounding_key = _resolve_rounding_target(
        sub,
        resolved_members,
        effective_self_weight=effective_self_weight,
        rounding_target_person_id=rounding_target_person_id,
        use_default_rounding_target=use_default_rounding_target,
    )
    weight_entries: list[tuple[str, int]] = []
    if effective_self_weight > 0:
        weight_entries.append(("self", effective_self_weight))
    for person, weight, _ in resolved_members:
        weight_entries.append((f"person:{person.id}", weight))

    unit_ceil_cents, remainder_cents, share_cents_map = compute_weighted_cents_shares(
        total_cents=total_cents,
        weights=weight_entries,
        rounding_recipient_key=rounding_key,
    )

    description = format_subscription_title(sub.title_template, billing_month, billing_year)
    charge_timestamp = f"{charge_date.isoformat()}T{charge_time.strftime('%H:%M')}:00"

    needs_credit_source = credit_amount_cents > 0
    needs_card_source = credit_amount_cents < total_cents
    if needs_credit_source and sub.credit_asset_account_id is None:
        raise HTTPException(
            status_code=400,
            detail="A credit asset account must be configured to apply credit",
        )
    if needs_card_source and fallback_asset_account_id is None:
        raise HTTPException(
            status_code=400,
            detail="A card / fallback asset account is required when credit does not cover 100%",
        )

    # Resolve Firefly names + optional duplicate search in parallel
    personal_exp_coro = _resolve_account_name_best_effort(
        sub.personal_expense_account_id,
        "expense",
        strict=strict_sources,
        expected_currency=sub.currency_code,
    )
    credit_src_coro = _resolve_account_name_best_effort(
        sub.credit_asset_account_id if needs_credit_source else None,
        "asset",
        strict=strict_sources,
        expected_currency=sub.currency_code,
    )
    card_src_coro = _resolve_account_name_best_effort(
        fallback_asset_account_id if needs_card_source else None,
        "asset",
        strict=strict_sources,
        expected_currency=sub.currency_code,
    )
    member_name_coros = [
        _resolve_account_name_best_effort(
            liab_id,
            "liabilities",
            strict=strict_sources,
            expected_currency=sub.currency_code,
        )
        for _, _, liab_id in resolved_members
    ]

    async def _no_dup_check() -> tuple[list[DuplicateMatch], Optional[PlannerWarning]]:
        return [], None

    dup_coro = (
        find_duplicate_transactions(description, strict=strict_duplicates)
        if check_duplicates
        else _no_dup_check()
    )

    gather_results = await asyncio.gather(
        personal_exp_coro,
        credit_src_coro,
        card_src_coro,
        dup_coro,
        *member_name_coros,
    )
    personal_exp_name = gather_results[0]
    credit_src_name = gather_results[1]
    card_src_name = gather_results[2]
    duplicate_matches, dup_warning = gather_results[3]
    member_account_names = list(gather_results[4:])

    self_share: Optional[ParticipantShare] = None
    if effective_self_weight > 0:
        self_share = ParticipantShare(
            recipient_key="self",
            person_id=None,
            display_name="You",
            weight=effective_self_weight,
            amount_cents=share_cents_map["self"],
            is_rounding_recipient=(rounding_key == "self" and remainder_cents > 0),
            destination_account_id=sub.personal_expense_account_id,
            destination_account_name=(
                personal_exp_name or f"Account #{sub.personal_expense_account_id}"
            ),
            is_self=True,
        )

    member_shares: list[ParticipantShare] = []
    for (person, weight, liab_id), liab_name in zip(resolved_members, member_account_names):
        key = f"person:{person.id}"
        member_shares.append(
            ParticipantShare(
                recipient_key=key,
                person_id=person.id,
                display_name=person.display_name,
                weight=weight,
                amount_cents=share_cents_map[key],
                is_rounding_recipient=(rounding_key == key and remainder_cents > 0),
                destination_account_id=liab_id,
                destination_account_name=liab_name or f"Account #{liab_id}",
                is_self=False,
            )
        )

    planned_groups, planner_warnings = plan_mixed_payment(
        self_share=self_share,
        member_shares=member_shares,
        credit_cents=credit_amount_cents,
        credit_asset_account_id=sub.credit_asset_account_id if needs_credit_source else None,
        credit_asset_account_name=credit_src_name,
        fallback_asset_account_id=fallback_asset_account_id if needs_card_source else None,
        fallback_asset_account_name=card_src_name,
        personal_category_name=sub.personal_category_name,
        member_category_name=sub.member_category_name,
        personal_tags=sub.personal_tags,
        member_tags=sub.member_tags,
        bill_id=sub.bill_id,
    )

    all_warnings = list(planner_warnings)
    if dup_warning is not None:
        all_warnings.append(dup_warning)

    all_shares = ([self_share] if self_share is not None else []) + member_shares
    return SubscriptionPlanResult(
        subscription=sub,
        description=description,
        charge_timestamp=charge_timestamp,
        total_amount_cents=total_cents,
        credit_amount_cents=credit_amount_cents,
        card_amount_cents=total_cents - credit_amount_cents,
        unit_ceil_cents=unit_ceil_cents,
        remainder_cents=remainder_cents,
        active_rounding_target_person_id=target_person_id,
        shares=all_shares,
        planned_transactions=planned_groups,
        warnings=all_warnings,
        duplicate_matches=duplicate_matches,
        requires_duplicate_confirmation=len(duplicate_matches) > 0,
    )


def build_firefly_transaction_payload(
    plan: SubscriptionPlanResult,
    group: PlannedTransactionGroup,
) -> dict[str, Any]:
    """Build exact Firefly III POST /api/v1/transactions JSON payload for one planned group."""
    tx_splits: list[dict[str, Any]] = []
    for split in group.splits:
        entry: dict[str, Any] = {
            "type": "withdrawal",
            "date": plan.charge_timestamp,
            "amount": f"{split.amount_cents / 100:.2f}",
            "description": plan.description,
            "source_id": str(group.source_account_id),
            "destination_id": str(split.destination_account_id),
            "tags": list(split.tags),
        }
        if split.category_name:
            entry["category_name"] = split.category_name
        if split.bill_id is not None:
            entry["bill_id"] = str(split.bill_id)
        tx_splits.append(entry)

    payload: dict[str, Any] = {
        "error_if_duplicate_hash": False,
        "apply_rules": False,
        "transactions": tx_splits,
    }
    if len(tx_splits) > 1:
        payload["group_title"] = plan.description
    return payload


async def execute_subscription_plan(
    session: Session,
    slug: str,
    *,
    charge_date: date,
    charge_time: dt_time,
    billing_month: int,
    billing_year: int,
    fallback_asset_account_id: Optional[int],
    credit_amount_cents: int,
    rounding_target_person_id: Optional[int],
    use_default_rounding_target: bool,
    override_total_amount_cents: Optional[int] = None,
    override_self_weight: Optional[int] = None,
    member_overrides: Optional[Sequence[tuple[int, int]]] = None,
    allow_duplicate: bool = False,
) -> ExecutionResult:
    """Recompute plan server-side, post 1–2 Firefly transactions, and save fallback card memory."""
    plan = await build_subscription_execution_plan(
        session,
        slug,
        charge_date=charge_date,
        charge_time=charge_time,
        billing_month=billing_month,
        billing_year=billing_year,
        fallback_asset_account_id=fallback_asset_account_id,
        credit_amount_cents=credit_amount_cents,
        rounding_target_person_id=rounding_target_person_id,
        use_default_rounding_target=use_default_rounding_target,
        override_total_amount_cents=override_total_amount_cents,
        override_self_weight=override_self_weight,
        member_overrides=member_overrides,
        check_duplicates=not allow_duplicate,
        strict_duplicates=not allow_duplicate,
        strict_sources=True,
    )

    if not allow_duplicate and plan.duplicate_matches:
        raise HTTPException(
            status_code=409,
            detail=(
                f"A transaction matching '{plan.description}' already exists in Firefly III. "
                "Confirm allow_duplicate=true to create anyway."
            ),
        )

    created_summaries: list[CreatedTransactionSummary] = []
    for idx, group in enumerate(plan.planned_transactions):
        payload = build_firefly_transaction_payload(plan, group)
        try:
            resp = await firefly_client.create_transaction(payload)
        except (httpx2.HTTPError, ValueError, RuntimeError) as exc:
            if idx > 0 and created_summaries:
                first_id = created_summaries[0].firefly_transaction_id
                first_ref = (
                    f"Credit transaction #{first_id}"
                    if first_id is not None
                    else "The credit transaction"
                )
                raise HTTPException(
                    status_code=502,
                    detail=(
                        f"{first_ref} was created in Firefly III, but the card remainder "
                        f"transaction failed: {exc}. Avoid re-posting the credit transaction."
                    ),
                ) from exc
            raise HTTPException(
                status_code=502,
                detail=f"Failed to create transaction in Firefly III: {exc}",
            ) from exc

        data_obj = resp.get("data") if isinstance(resp, dict) else None
        raw_id = data_obj.get("id") if isinstance(data_obj, dict) else None
        try:
            ff_tx_id: Optional[int] = int(raw_id) if raw_id is not None else None
        except (TypeError, ValueError):
            ff_tx_id = None

        created_summaries.append(
            CreatedTransactionSummary(
                role=group.role,
                firefly_transaction_id=ff_tx_id,
                source_account_id=group.source_account_id,
                source_account_name=group.source_account_name,
                total_cents=group.total_cents,
                split_count=len(group.splits),
            )
        )

    if (
        any(group.role == "card" for group in plan.planned_transactions)
        and fallback_asset_account_id is not None
    ):
        plan.subscription.last_fallback_asset_account_id = fallback_asset_account_id
        plan.subscription.updated_at = datetime.now(timezone.utc)
        session.add(plan.subscription)
        session.commit()

    return ExecutionResult(
        slug=plan.subscription.slug,
        description=plan.description,
        charge_timestamp=plan.charge_timestamp,
        total_amount_cents=plan.total_amount_cents,
        credit_amount_cents=plan.credit_amount_cents,
        card_amount_cents=plan.card_amount_cents,
        transactions_created=len(created_summaries),
        created_transactions=created_summaries,
        warnings=plan.warnings,
    )

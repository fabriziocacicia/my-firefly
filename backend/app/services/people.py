import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

import httpx
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.models.account_metadata import AccountMetadata, AccountRole, RefundAccountMapping
from app.models.company import CompanyAccountLink
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.services.firefly import firefly_client

logger = logging.getLogger(__name__)

FIREFLY_TYPE_BY_PERSON_TYPE: dict[PersonAccountType, str] = {
    PersonAccountType.EXPENSE: "expense",
    PersonAccountType.LIABILITY: "liabilities",
    PersonAccountType.REVENUE: "revenue",
}


def normalize_person_name(name: str) -> str:
    """Return canonical lowercase single-spaced key for case-insensitive uniqueness."""
    return " ".join(name.strip().lower().split())


def clean_display_name(name: str) -> str:
    """Collapse surrounding/internal whitespace and reject empty display names."""
    cleaned = " ".join(name.strip().split())
    if not cleaned:
        raise HTTPException(status_code=400, detail="Person display_name cannot be empty")
    return cleaned


def normalize_currency_code(raw: Optional[str], default_currency: str = "EUR") -> str:
    """Normalize currency codes to uppercase ISO strings with explicit default fallback."""
    if raw and str(raw).strip():
        return str(raw).strip().upper()
    if default_currency and str(default_currency).strip():
        return str(default_currency).strip().upper()
    return "EUR"


async def resolve_firefly_account_currency(
    firefly_account_id: int,
    account_type: PersonAccountType,
) -> tuple[dict[str, Any], str]:
    """Validate Firefly account type and resolve its normalized currency code."""
    expected_type = FIREFLY_TYPE_BY_PERSON_TYPE[account_type]
    try:
        account = await firefly_client.get_account_by_id(
            firefly_account_id, expected_type=expected_type
        )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502, detail=f"Unable to validate Firefly account: {exc}"
        ) from exc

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


async def fetch_firefly_account_lookup(
    required_types: set[PersonAccountType],
) -> tuple[dict[tuple[PersonAccountType, int], dict[str, Any]], bool]:
    """Fetch required Firefly account directories in parallel, degrading gracefully if unreachable."""
    if not required_types:
        return {}, True

    fetchers = {
        PersonAccountType.EXPENSE: firefly_client.get_all_expense_accounts,
        PersonAccountType.LIABILITY: firefly_client.get_all_liability_accounts,
        PersonAccountType.REVENUE: firefly_client.get_all_revenue_accounts,
    }
    ordered_types = sorted(required_types, key=lambda t: t.value)
    try:
        results = await asyncio.gather(*(fetchers[t]() for t in ordered_types))
    except Exception as exc:
        logger.warning("Failed to enrich people accounts from Firefly: %s", exc)
        return {}, False

    lookup: dict[tuple[PersonAccountType, int], dict[str, Any]] = {}
    for acc_type, accounts in zip(ordered_types, results):
        for acc in accounts:
            try:
                acc_id = int(acc.get("id"))
            except (TypeError, ValueError):
                continue
            lookup[(acc_type, acc_id)] = acc
    return lookup, True


def sync_expense_account_metadata_as_person(
    session: Session,
    firefly_account_id: int,
    now: datetime,
) -> None:
    """Ensure local AccountMetadata for a linked expense account reflects AccountRole.PERSON."""
    meta = session.get(AccountMetadata, firefly_account_id)
    if meta is None:
        meta = AccountMetadata(
            firefly_account_id=firefly_account_id,
            role=AccountRole.PERSON,
            category=None,
            business_types=[],
            company_id=None,
            music_store_provider=None,
            created_at=now,
            updated_at=now,
        )
    else:
        meta.role = AccountRole.PERSON
        meta.category = None
        meta.business_types = []
        meta.company_id = None
        meta.music_store_provider = None
        meta.updated_at = now
    session.add(meta)


def reset_expense_account_metadata_if_person(
    session: Session,
    firefly_account_id: int,
    now: datetime,
) -> None:
    """Revert AccountMetadata(role=person) back to unclassified when unlinked."""
    meta = session.get(AccountMetadata, firefly_account_id)
    if meta is not None and meta.role == AccountRole.PERSON:
        meta.role = AccountRole.UNCLASSIFIED
        meta.updated_at = now
        session.add(meta)


async def prepare_resolved_account_links(
    session: Session,
    items: Sequence[tuple[int, PersonAccountType]],
    *,
    person_id: Optional[int] = None,
) -> list[tuple[int, PersonAccountType, str]]:
    """
    Validate uniqueness invariants and resolve live Firefly currencies for a batch of links
    before mutating database state.
    """
    if not items:
        return []

    seen_ids: set[int] = set()
    for acc_id, _ in items:
        if acc_id in seen_ids:
            raise HTTPException(
                status_code=400,
                detail=f"Duplicate firefly_account_id #{acc_id} in request",
            )
        seen_ids.add(acc_id)

    resolved: list[tuple[int, PersonAccountType, str]] = []
    for acc_id, acc_type in items:
        _, currency_code = await resolve_firefly_account_currency(acc_id, acc_type)
        resolved.append((acc_id, acc_type, currency_code))

    existing_slots: set[tuple[PersonAccountType, str]] = set()
    if person_id is not None:
        person_links = session.exec(
            select(PersonAccountLink).where(PersonAccountLink.person_id == person_id)
        ).all()
        existing_slots = {(link.account_type, link.currency_code) for link in person_links}

    batch_slots: set[tuple[PersonAccountType, str]] = set()
    for acc_id, acc_type, currency_code in resolved:
        if acc_type == PersonAccountType.LIABILITY:
            if session.get(RefundAccountMapping, acc_id) is not None:
                raise HTTPException(
                    status_code=409,
                    detail="Liability account is already associated with a store refund mapping",
                )

        existing_owner = session.get(PersonAccountLink, acc_id)
        if existing_owner is not None:
            if person_id is not None and existing_owner.person_id == person_id:
                raise HTTPException(
                    status_code=409,
                    detail=f"Firefly account #{acc_id} is already linked to this person",
                )
            raise HTTPException(
                status_code=409,
                detail=f"Firefly account #{acc_id} is already linked to another person",
            )

        slot = (acc_type, currency_code)
        if slot in existing_slots or slot in batch_slots:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Person already has a linked {acc_type.value} account for currency "
                    f"{currency_code}"
                ),
            )
        batch_slots.add(slot)

    return resolved


def attach_resolved_links(
    session: Session,
    person: Person,
    resolved: Sequence[tuple[int, PersonAccountType, str]],
    now: datetime,
) -> list[PersonAccountLink]:
    """Persist validated PersonAccountLink rows and sync expense metadata."""
    created: list[PersonAccountLink] = []
    for acc_id, acc_type, currency_code in resolved:
        link = PersonAccountLink(
            firefly_account_id=acc_id,
            person_id=person.id,
            account_type=acc_type,
            currency_code=currency_code,
            created_at=now,
            updated_at=now,
        )
        session.add(link)
        if acc_type == PersonAccountType.EXPENSE:
            sync_expense_account_metadata_as_person(session, acc_id, now)
        created.append(link)
    return created


async def attach_accounts_to_person(
    session: Session,
    person: Person,
    items: Sequence[tuple[int, PersonAccountType]],
) -> list[PersonAccountLink]:
    """Validate and persist one or more Firefly account links onto an existing Person."""
    resolved = await prepare_resolved_account_links(session, items, person_id=person.id)
    now = datetime.now(timezone.utc)
    links = attach_resolved_links(session, person, resolved, now)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise HTTPException(
            status_code=409,
            detail="Account link conflicts with an existing person or currency slot",
        ) from exc
    return links


def unlink_person_account(
    session: Session,
    person_id: int,
    firefly_account_id: int,
) -> None:
    """Remove a single Firefly account link from a Person and reset expense metadata if needed."""
    person = session.get(Person, person_id)
    if person is None:
        raise HTTPException(status_code=404, detail=f"Person #{person_id} not found")

    link = session.get(PersonAccountLink, firefly_account_id)
    if link is None or link.person_id != person_id:
        raise HTTPException(
            status_code=404,
            detail=f"Account #{firefly_account_id} is not linked to person #{person_id}",
        )

    now = datetime.now(timezone.utc)
    if link.account_type == PersonAccountType.EXPENSE:
        reset_expense_account_metadata_if_person(session, firefly_account_id, now)

    session.delete(link)
    session.commit()


def delete_person(session: Session, person_id: int) -> None:
    """Delete a Person locally, cascading links and reverting expense Person metadata."""
    person = session.exec(
        select(Person)
        .where(Person.id == person_id)
        .options(selectinload(Person.account_links))
    ).first()
    if person is None:
        raise HTTPException(status_code=404, detail=f"Person #{person_id} not found")

    now = datetime.now(timezone.utc)
    for link in person.account_links:
        if link.account_type == PersonAccountType.EXPENSE:
            reset_expense_account_metadata_if_person(session, link.firefly_account_id, now)

    session.delete(person)
    session.commit()


def get_person_account_for_currency(
    session: Session,
    person_id: int,
    account_type: PersonAccountType,
    currency_code: str = "EUR",
) -> Optional[PersonAccountLink]:
    """Resolve a Person's linked Firefly account for a specific type and currency."""
    normalized_currency = normalize_currency_code(currency_code)
    return session.exec(
        select(PersonAccountLink).where(
            PersonAccountLink.person_id == person_id,
            PersonAccountLink.account_type == account_type,
            PersonAccountLink.currency_code == normalized_currency,
        )
    ).first()


def list_people_with_account_type(
    session: Session,
    account_type: PersonAccountType,
    currency_code: str = "EUR",
) -> list[tuple[Person, PersonAccountLink]]:
    """List all People having a linked Firefly account of the requested type and currency."""
    normalized_currency = normalize_currency_code(currency_code)
    rows = session.exec(
        select(Person, PersonAccountLink)
        .join(PersonAccountLink, PersonAccountLink.person_id == Person.id)
        .where(
            PersonAccountLink.account_type == account_type,
            PersonAccountLink.currency_code == normalized_currency,
        )
        .order_by(Person.normalized_name)
    ).all()
    return list(rows)


_KNOWN_TRAILING_CURRENCY_TOKENS = {"EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"}
_LIABILITY_PREFIX_RE = re.compile(r"^iou(?::\s*|\s+)(.+)$", re.IGNORECASE)
_REVENUE_PREFIX_RE = re.compile(r"^margins(?::\s*|\s+)(.+)$", re.IGNORECASE)
_SUGGEST_TYPE_ORDER = {
    PersonAccountType.EXPENSE: 0,
    PersonAccountType.LIABILITY: 1,
    PersonAccountType.REVENUE: 2,
}


def extract_person_candidate_name(
    raw_name: str,
    account_type: PersonAccountType,
    currency_code: Optional[str] = None,
) -> Optional[str]:
    """Strip IOU/Margins prefixes and trailing ISO currency suffixes into a candidate person name."""
    cleaned = raw_name.strip()
    if not cleaned:
        return None

    if account_type == PersonAccountType.LIABILITY:
        if cleaned.lower().startswith("refund"):
            return None
        match = _LIABILITY_PREFIX_RE.match(cleaned)
        if not match:
            return None
        cleaned = match.group(1)
    elif account_type == PersonAccountType.REVENUE:
        match = _REVENUE_PREFIX_RE.match(cleaned)
        if not match:
            return None
        cleaned = match.group(1)

    cleaned = cleaned.strip(" :-")
    tokens = cleaned.split()
    if len(tokens) >= 2:
        last = tokens[-1]
        expected_currency = currency_code.strip().upper() if currency_code else None
        if last.isalpha() and len(last) == 3 and (
            (expected_currency and last.upper() == expected_currency)
            or last in _KNOWN_TRAILING_CURRENCY_TOKENS
        ):
            tokens = tokens[:-1]

    result = " ".join(tokens).strip(" :-")
    return result or None


async def suggest_people_from_firefly(session: Session) -> list[dict[str, Any]]:
    """
    Scan live Firefly expense, liability, and revenue accounts read-only and group
    unlinked person candidates into attach_existing / create_new suggestions.
    """
    try:
        expense_accounts, liability_accounts, revenue_accounts = await asyncio.gather(
            firefly_client.get_all_expense_accounts(),
            firefly_client.get_all_liability_accounts(),
            firefly_client.get_all_revenue_accounts(),
        )
    except (httpx.HTTPError, RuntimeError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to fetch Firefly accounts for suggestions: {exc}",
        ) from exc

    existing_links = session.exec(select(PersonAccountLink)).all()
    linked_ids = {link.firefly_account_id for link in existing_links}
    occupied_slots_by_person: dict[int, set[tuple[PersonAccountType, str]]] = {}
    for link in existing_links:
        occupied_slots_by_person.setdefault(link.person_id, set()).add(
            (link.account_type, link.currency_code)
        )

    refund_liability_ids = {
        row.liability_account_id for row in session.exec(select(RefundAccountMapping)).all()
    }
    people_by_norm = {
        person.normalized_name: person for person in session.exec(select(Person)).all()
    }
    meta_by_id = {
        meta.firefly_account_id: meta for meta in session.exec(select(AccountMetadata)).all()
    }
    company_link_ids = {
        row.firefly_account_id for row in session.exec(select(CompanyAccountLink)).all()
    }

    default_currency_cache: Optional[str] = None

    async def _resolve_currency(raw_currency: Optional[str]) -> str:
        nonlocal default_currency_cache
        if raw_currency and str(raw_currency).strip():
            return str(raw_currency).strip().upper()
        if default_currency_cache is None:
            default_currency_cache = await firefly_client.get_default_currency_code()
        return normalize_currency_code(raw_currency, default_currency_cache)

    grouped: dict[str, list[dict[str, Any]]] = {}
    discovered_iou_margin_groups: set[str] = set()

    for raw_list, acc_type in (
        (liability_accounts, PersonAccountType.LIABILITY),
        (revenue_accounts, PersonAccountType.REVENUE),
    ):
        for acc in raw_list:
            try:
                acc_id = int(acc.get("id"))
            except (TypeError, ValueError):
                continue
            attrs = acc.get("attributes", {})
            if not bool(attrs.get("active", True)):
                continue
            if acc_id in linked_ids:
                continue
            if acc_type == PersonAccountType.LIABILITY:
                if acc_id in refund_liability_ids:
                    continue
                if str(attrs.get("liability_type") or "").strip().lower() == "loan":
                    continue

            name = str(attrs.get("name") or "").strip()
            raw_currency = attrs.get("currency_code")
            candidate_name = extract_person_candidate_name(
                name, acc_type, str(raw_currency) if raw_currency else None
            )
            if not candidate_name:
                continue

            currency_code = await _resolve_currency(raw_currency)
            norm = normalize_person_name(candidate_name)
            if not norm:
                continue

            discovered_iou_margin_groups.add(norm)
            grouped.setdefault(norm, []).append(
                {
                    "firefly_account_id": acc_id,
                    "account_type": acc_type,
                    "account_name": name,
                    "currency_code": currency_code,
                    "candidate_name": candidate_name,
                }
            )

    for acc in expense_accounts:
        try:
            acc_id = int(acc.get("id"))
        except (TypeError, ValueError):
            continue
        attrs = acc.get("attributes", {})
        if not bool(attrs.get("active", True)):
            continue
        if acc_id in linked_ids:
            continue

        meta = meta_by_id.get(acc_id)
        if meta is not None:
            if meta.role not in (AccountRole.PERSON, AccountRole.UNCLASSIFIED):
                continue
        elif acc_id in company_link_ids:
            continue

        name = str(attrs.get("name") or "").strip()
        raw_currency = attrs.get("currency_code")
        candidate_name = extract_person_candidate_name(
            name,
            PersonAccountType.EXPENSE,
            str(raw_currency) if raw_currency else None,
        )
        if not candidate_name:
            continue
        norm = normalize_person_name(candidate_name)
        if not norm:
            continue

        is_person_role = meta is not None and meta.role == AccountRole.PERSON
        if not (
            is_person_role
            or norm in people_by_norm
            or norm in discovered_iou_margin_groups
        ):
            continue

        currency_code = await _resolve_currency(raw_currency)
        grouped.setdefault(norm, []).append(
            {
                "firefly_account_id": acc_id,
                "account_type": PersonAccountType.EXPENSE,
                "account_name": name,
                "currency_code": currency_code,
                "candidate_name": candidate_name,
            }
        )

    suggestions: list[dict[str, Any]] = []
    for norm, candidates in grouped.items():
        candidates.sort(
            key=lambda item: (
                _SUGGEST_TYPE_ORDER.get(item["account_type"], 99),
                item["currency_code"],
                item["firefly_account_id"],
            )
        )

        existing_person = people_by_norm.get(norm)
        if existing_person is not None:
            mode = "attach_existing"
            existing_person_id = existing_person.id
            suggested_name = existing_person.display_name
            initial_occupied = occupied_slots_by_person.get(existing_person.id, set())
        else:
            mode = "create_new"
            existing_person_id = None
            preferred = sorted(
                candidates,
                key=lambda item: (
                    _SUGGEST_TYPE_ORDER.get(item["account_type"], 99),
                    0 if item["currency_code"] == "EUR" else 1,
                    item["firefly_account_id"],
                ),
            )
            suggested_name = preferred[0]["candidate_name"]
            initial_occupied = set()

        claimed_slots = set(initial_occupied)
        annotated_accounts: list[dict[str, Any]] = []
        for item in candidates:
            slot = (item["account_type"], item["currency_code"])
            if slot in initial_occupied:
                slot_conflict = True
                conflict_reason = (
                    f"Person already has a linked {item['account_type'].value} account "
                    f"for {item['currency_code']}"
                )
            elif slot in claimed_slots:
                slot_conflict = True
                conflict_reason = (
                    f"Duplicate {item['account_type'].value} suggestion for "
                    f"{item['currency_code']}"
                )
            else:
                slot_conflict = False
                conflict_reason = None
                claimed_slots.add(slot)

            annotated_accounts.append(
                {
                    "firefly_account_id": item["firefly_account_id"],
                    "account_type": item["account_type"],
                    "account_name": item["account_name"],
                    "currency_code": item["currency_code"],
                    "slot_conflict": slot_conflict,
                    "conflict_reason": conflict_reason,
                    "selected_by_default": not slot_conflict,
                }
            )

        suggestions.append(
            {
                "mode": mode,
                "existing_person_id": existing_person_id,
                "suggested_name": suggested_name,
                "normalized_name": norm,
                "accounts": annotated_accounts,
            }
        )

    suggestions.sort(key=lambda s: (0 if s["mode"] == "attach_existing" else 1, s["normalized_name"]))
    return suggestions

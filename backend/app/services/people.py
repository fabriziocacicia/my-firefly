import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

import httpx
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.models.account_metadata import AccountMetadata, AccountRole, RefundAccountMapping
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

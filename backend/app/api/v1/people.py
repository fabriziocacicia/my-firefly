from datetime import datetime
from typing import Any, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.core.database import get_session
from app.models.person import Person, PersonAccountType
from app.services.people import (
    attach_accounts_to_person,
    create_person_record,
    delete_person,
    fetch_firefly_account_lookup,
    suggest_people_from_firefly,
    unlink_person_account,
    update_person_record,
)

router = APIRouter(prefix="/people", tags=["People"])


class PersonAccountLinkCreate(BaseModel):
    firefly_account_id: int = Field(gt=0)
    account_type: PersonAccountType


class PersonAccountBulkLinkRequest(BaseModel):
    accounts: List[PersonAccountLinkCreate]


class PersonCreate(BaseModel):
    display_name: str
    notes: Optional[str] = None
    accounts: List[PersonAccountLinkCreate] = []


class PersonUpdate(BaseModel):
    display_name: Optional[str] = None
    notes: Optional[str] = None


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


class PersonSuggestedAccountRead(BaseModel):
    firefly_account_id: int
    account_type: PersonAccountType
    account_name: str
    currency_code: str
    slot_conflict: bool
    conflict_kind: Optional[Literal["existing_person_slot", "duplicate_in_group"]] = None
    conflict_reason: Optional[str] = None
    selected_by_default: bool


class PersonSuggestionRead(BaseModel):
    mode: Literal["attach_existing", "create_new"]
    existing_person_id: Optional[int] = None
    suggested_name: str
    accounts: List[PersonSuggestedAccountRead] = []


_TYPE_SORT_ORDER = {
    PersonAccountType.EXPENSE: 0,
    PersonAccountType.LIABILITY: 1,
    PersonAccountType.REVENUE: 2,
}


def _build_person_read(
    person: Person,
    lookup: dict[tuple[PersonAccountType, int], dict],
    firefly_enriched: bool,
) -> PersonRead:
    sorted_links = sorted(
        person.account_links,
        key=lambda l: (
            _TYPE_SORT_ORDER.get(l.account_type, 99),
            l.currency_code,
            l.firefly_account_id,
        ),
    )
    account_reads: List[PersonAccountLinkRead] = []
    for link in sorted_links:
        ff_acc = lookup.get((link.account_type, link.firefly_account_id))
        attrs = ff_acc.get("attributes", {}) if ff_acc else {}
        balance = (
            str(attrs.get("current_balance"))
            if link.account_type == PersonAccountType.LIABILITY
            and ff_acc is not None
            and attrs.get("current_balance") is not None
            else None
        )
        account_reads.append(
            PersonAccountLinkRead(
                firefly_account_id=link.firefly_account_id,
                account_type=link.account_type,
                currency_code=link.currency_code,
                account_name=attrs.get("name") if ff_acc else None,
                active=bool(attrs.get("active", True)) if ff_acc else None,
                current_balance=balance,
                created_at=link.created_at,
            )
        )

    return PersonRead(
        id=person.id,
        display_name=person.display_name,
        notes=person.notes,
        created_at=person.created_at,
        updated_at=person.updated_at,
        firefly_enriched=firefly_enriched,
        accounts=account_reads,
    )


async def _load_enriched_person(
    session: Session,
    person_id: int,
    *,
    preloaded_lookup: Optional[dict[tuple[PersonAccountType, int], dict[str, Any]]] = None,
) -> PersonRead:
    person = session.exec(
        select(Person)
        .where(Person.id == person_id)
        .options(selectinload(Person.account_links))
    ).first()
    if person is None:
        raise HTTPException(status_code=404, detail=f"Person #{person_id} not found")

    required_types = {
        link.account_type
        for link in person.account_links
        if not preloaded_lookup
        or (link.account_type, link.firefly_account_id) not in preloaded_lookup
    }
    if required_types:
        fetched_lookup, enriched = await fetch_firefly_account_lookup(required_types)
        lookup = {**fetched_lookup, **(preloaded_lookup or {})}
    else:
        lookup = dict(preloaded_lookup or {})
        enriched = True
    return _build_person_read(person, lookup, enriched)


@router.get("", response_model=List[PersonRead])
async def list_people(session: Session = Depends(get_session)):
    people = session.exec(
        select(Person)
        .options(selectinload(Person.account_links))
        .order_by(Person.normalized_name)
    ).all()
    required_types = {
        link.account_type for person in people for link in person.account_links
    }
    lookup, enriched = await fetch_firefly_account_lookup(required_types)
    return [_build_person_read(person, lookup, enriched) for person in people]


@router.get("/suggestions", response_model=List[PersonSuggestionRead])
async def get_person_suggestions(session: Session = Depends(get_session)):
    return await suggest_people_from_firefly(session)


@router.get("/{person_id}", response_model=PersonRead)
async def get_person(person_id: int, session: Session = Depends(get_session)):
    return await _load_enriched_person(session, person_id)


@router.post("", status_code=201, response_model=PersonRead)
async def create_person(
    payload: PersonCreate,
    session: Session = Depends(get_session),
):
    items = [(item.firefly_account_id, item.account_type) for item in payload.accounts]
    person, preloaded_lookup = await create_person_record(
        session,
        display_name=payload.display_name,
        notes=payload.notes,
        items=items,
    )
    return await _load_enriched_person(
        session, person.id, preloaded_lookup=preloaded_lookup
    )


@router.patch("/{person_id}", response_model=PersonRead)
async def update_person(
    person_id: int,
    payload: PersonUpdate,
    session: Session = Depends(get_session),
):
    update_person_record(
        session,
        person_id,
        display_name=payload.display_name,
        update_display_name="display_name" in payload.model_fields_set,
        notes=payload.notes,
        update_notes="notes" in payload.model_fields_set,
    )
    return await _load_enriched_person(session, person_id)


@router.delete("/{person_id}", status_code=204)
def remove_person(person_id: int, session: Session = Depends(get_session)):
    delete_person(session, person_id)


@router.post("/{person_id}/accounts", status_code=201, response_model=PersonRead)
async def add_person_account(
    person_id: int,
    payload: PersonAccountLinkCreate,
    session: Session = Depends(get_session),
):
    person = session.get(Person, person_id)
    if person is None:
        raise HTTPException(status_code=404, detail=f"Person #{person_id} not found")

    _, preloaded_lookup = await attach_accounts_to_person(
        session, person, [(payload.firefly_account_id, payload.account_type)]
    )
    return await _load_enriched_person(
        session, person_id, preloaded_lookup=preloaded_lookup
    )


@router.post("/{person_id}/accounts/bulk", status_code=201, response_model=PersonRead)
async def bulk_add_person_accounts(
    person_id: int,
    payload: PersonAccountBulkLinkRequest,
    session: Session = Depends(get_session),
):
    person = session.get(Person, person_id)
    if person is None:
        raise HTTPException(status_code=404, detail=f"Person #{person_id} not found")
    if not payload.accounts:
        raise HTTPException(status_code=400, detail="At least one account is required")

    items = [(item.firefly_account_id, item.account_type) for item in payload.accounts]
    _, preloaded_lookup = await attach_accounts_to_person(session, person, items)
    return await _load_enriched_person(
        session, person_id, preloaded_lookup=preloaded_lookup
    )


@router.delete("/{person_id}/accounts/{firefly_account_id}", status_code=204)
def remove_person_account(
    person_id: int,
    firefly_account_id: int,
    session: Session = Depends(get_session),
):
    unlink_person_account(session, person_id, firefly_account_id)

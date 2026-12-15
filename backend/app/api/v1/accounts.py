from datetime import datetime, timezone
from typing import Optional, List, Literal
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.core.database import get_session
from app.models.account_metadata import (
    AccountRole,
    MUSIC_STORE_PROVIDERS,
    AccountMetadata,
    AccountMetadataUpdate,
    RefundAccountMapping,
)
from app.models.company import Company
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.services.classification import (
    LOCAL_BUSINESS_ROLES,
    ResolvedAccountClassification,
    get_company_business_types,
    normalize_business_types,
    resolve_account_classification,
)
from app.services.firefly import firefly_client
from app.services.people import resolve_firefly_account_currency
from app.services.refund_accounts import (
    firefly_account_sync_lock,
    retry_refund_account_history,
)

router = APIRouter(prefix="/accounts", tags=["Account Metadata"])


class AccountMetadataResponse(BaseModel):
    firefly_account_id: int
    role: AccountRole
    category: Optional[str] = None
    is_inherited_category: bool = False
    business_types: List[str] = []
    inherited_business_types: List[str] = []
    effective_business_types: List[str] = []
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    music_store_provider: Optional[str] = None
    person_id: Optional[int] = None
    person_name: Optional[str] = None
    notes: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class RefundAccountMappingResponse(BaseModel):
    liability_account_id: int
    store_account_id: int
    history_status: Literal["pending", "completed", "failed"]
    history_error: Optional[str] = None


class RefundAccountMappingCreate(BaseModel):
    liability_account_id: int
    store_account_id: int


class RefundAccountMappingUpdate(BaseModel):
    store_account_id: int


async def _validate_refund_accounts(liability_account_id: int, store_account_id: int) -> None:
    try:
        liability = await firefly_client.get_account_by_id(
            liability_account_id, expected_type="liabilities"
        )
        store = await firefly_client.get_account_by_id(
            store_account_id, expected_type="expense"
        )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502, detail=f"Unable to validate Firefly accounts: {exc}"
        ) from exc

    if liability is None:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly liability account #{liability_account_id} not found",
        )
    if store is None:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly expense account #{store_account_id} not found",
        )


def _refund_mapping_response(
    mapping: RefundAccountMapping,
) -> RefundAccountMappingResponse:
    return RefundAccountMappingResponse(
        liability_account_id=mapping.liability_account_id,
        store_account_id=mapping.store_account_id,
        history_status=mapping.history_status,
        history_error=mapping.history_error,
    )


@router.get(
    "/refund-mappings",
    response_model=List[RefundAccountMappingResponse],
)
def list_refund_account_mappings(session: Session = Depends(get_session)):
    mappings = session.exec(
        select(RefundAccountMapping).order_by(RefundAccountMapping.liability_account_id)
    ).all()
    return [_refund_mapping_response(mapping) for mapping in mappings]


@router.post(
    "/refund-mappings",
    status_code=201,
    response_model=RefundAccountMappingResponse,
)
async def create_refund_account_mapping(
    payload: RefundAccountMappingCreate,
    session: Session = Depends(get_session),
):
    await _validate_refund_accounts(
        payload.liability_account_id, payload.store_account_id
    )
    async with firefly_account_sync_lock:
        if session.get(PersonAccountLink, payload.liability_account_id):
            raise HTTPException(
                status_code=409,
                detail="Liability account is already linked to a person",
            )
        if session.get(RefundAccountMapping, payload.liability_account_id):
            raise HTTPException(
                status_code=409, detail="Liability account is already associated"
            )
        store_mapping = session.exec(
            select(RefundAccountMapping).where(
                RefundAccountMapping.store_account_id == payload.store_account_id
            )
        ).first()
        if store_mapping:
            raise HTTPException(status_code=409, detail="Store already has a refund account")

        mapping = RefundAccountMapping(
            liability_account_id=payload.liability_account_id,
            store_account_id=payload.store_account_id,
        )
        session.add(mapping)
        try:
            session.commit()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(
                status_code=409, detail="Refund account is already associated"
            ) from exc
        session.refresh(mapping)
        mapping = await retry_refund_account_history(session, mapping)
        if mapping.history_status == "failed":
            raise HTTPException(
                status_code=502,
                detail=(
                    "Refund account was associated, but its history could not be "
                    f"completed: {mapping.history_error}"
                ),
            )
        return _refund_mapping_response(mapping)


@router.put(
    "/refund-mappings/{liability_account_id}",
    response_model=RefundAccountMappingResponse,
)
async def update_refund_account_mapping(
    liability_account_id: int,
    payload: RefundAccountMappingUpdate,
    session: Session = Depends(get_session),
):
    mapping = session.get(RefundAccountMapping, liability_account_id)
    if not mapping:
        raise HTTPException(status_code=404, detail="Refund account mapping not found")
    await _validate_refund_accounts(liability_account_id, payload.store_account_id)
    async with firefly_account_sync_lock:
        mapping = session.get(RefundAccountMapping, liability_account_id)
        if not mapping:
            raise HTTPException(status_code=404, detail="Refund account mapping not found")
        store_mapping = session.exec(
            select(RefundAccountMapping).where(
                RefundAccountMapping.store_account_id == payload.store_account_id,
                RefundAccountMapping.liability_account_id != liability_account_id,
            )
        ).first()
        if store_mapping:
            raise HTTPException(status_code=409, detail="Store already has a refund account")

        mapping.store_account_id = payload.store_account_id
        mapping.updated_at = datetime.now(timezone.utc)
        session.add(mapping)
        try:
            session.commit()
        except IntegrityError as exc:
            session.rollback()
            raise HTTPException(
                status_code=409, detail="Store already has a refund account"
            ) from exc
        session.refresh(mapping)
        return _refund_mapping_response(mapping)


@router.delete("/refund-mappings/{liability_account_id}", status_code=204)
async def delete_refund_account_mapping(
    liability_account_id: int,
    session: Session = Depends(get_session),
):
    async with firefly_account_sync_lock:
        mapping = session.get(RefundAccountMapping, liability_account_id)
        if not mapping:
            raise HTTPException(status_code=404, detail="Refund account mapping not found")
        session.delete(mapping)
        session.commit()


@router.post(
    "/refund-mappings/{liability_account_id}/history",
    response_model=RefundAccountMappingResponse,
)
async def retry_refund_mapping_history(
    liability_account_id: int,
    session: Session = Depends(get_session),
):
    mapping = session.get(RefundAccountMapping, liability_account_id)
    if not mapping:
        raise HTTPException(status_code=404, detail="Refund account mapping not found")
    async with firefly_account_sync_lock:
        mapping = session.get(RefundAccountMapping, liability_account_id)
        if not mapping:
            raise HTTPException(
                status_code=404, detail="Refund account mapping not found"
            )
        mapping = await retry_refund_account_history(session, mapping)
    if mapping.history_status == "failed":
        raise HTTPException(
            status_code=502,
            detail=f"Refund account history could not be completed: {mapping.history_error}",
        )
    return _refund_mapping_response(mapping)


def _build_metadata_response(
    account_id: int,
    meta: Optional[AccountMetadata],
    resolved: ResolvedAccountClassification,
) -> AccountMetadataResponse:
    return AccountMetadataResponse(
        firefly_account_id=meta.firefly_account_id if meta else account_id,
        role=resolved.role,
        category=resolved.category,
        is_inherited_category=resolved.is_inherited_category,
        business_types=resolved.business_types,
        inherited_business_types=resolved.inherited_business_types,
        effective_business_types=resolved.effective_business_types,
        company_id=resolved.company_id,
        company_name=resolved.company_name,
        music_store_provider=resolved.music_store_provider,
        person_id=resolved.person_id,
        person_name=resolved.person_name,
        notes=meta.notes if meta else None,
        created_at=meta.created_at if meta else None,
        updated_at=meta.updated_at if meta else None,
    )


def _get_expense_person_link(session: Session, account_id: int) -> Optional[PersonAccountLink]:
    return session.exec(
        select(PersonAccountLink)
        .where(
            PersonAccountLink.firefly_account_id == account_id,
            PersonAccountLink.account_type == PersonAccountType.EXPENSE,
        )
        .options(selectinload(PersonAccountLink.person))
    ).first()


@router.get("/{account_id}/metadata", response_model=AccountMetadataResponse)
def get_account_metadata(
    account_id: int,
    session: Session = Depends(get_session),
):
    """Fetch metadata for a single Firefly account, falling back to unclassified."""
    meta = session.get(AccountMetadata, account_id)
    company = session.get(Company, meta.company_id) if (meta and meta.company_id) else None
    person_link = _get_expense_person_link(session, account_id)
    resolved = resolve_account_classification(
        meta, company_override=company, person_link=person_link
    )
    return _build_metadata_response(account_id, meta, resolved)


@router.put("/{account_id}/metadata", response_model=AccountMetadataResponse)
async def update_account_metadata(
    account_id: int,
    payload: AccountMetadataUpdate,
    session: Session = Depends(get_session),
):
    """
    Update or create local metadata for an account.
    Validation rules:
    - CHAIN: requires company_id to exist; category is cleared; business_types allow branch-specific additions.
    - LOCAL_BUSINESS / PHYSICAL_STORE / INDEPENDENT: company_id is cleared; category and business_types are supported.
    - ECOMMERCE / SERVICE: category is supported; business_types are cleared.
    - MUSIC_STORE: requires valid music_store_provider; category, business_types, and company_id are cleared.
    - PERSON: optionally links/unlinks a Person via PersonAccountLink; clears store/company fields.
    - UNCLASSIFIED: clears all role-specific fields and removes any PersonAccountLink.
    """
    role = payload.role
    company_id: Optional[int] = None
    category: Optional[str] = None
    business_types: List[str] = []
    music_store_provider: Optional[str] = None
    company: Optional[Company] = None
    person_override: Optional[Person] = None
    person_link = _get_expense_person_link(session, account_id)
    now = datetime.now(timezone.utc)

    if role == AccountRole.CHAIN:
        if not payload.company_id:
            raise HTTPException(
                status_code=400,
                detail="A parent company_id is required when role is 'chain'",
            )
        company = session.get(Company, payload.company_id)
        if not company:
            raise HTTPException(
                status_code=404,
                detail=f"Company #{payload.company_id} not found",
            )
        company_id = company.id
        category = None
        inherited = get_company_business_types(company)
        business_types = normalize_business_types(payload.business_types, exclude=inherited)
    elif role in LOCAL_BUSINESS_ROLES:
        category = (
            payload.category.strip()
            if payload.category and payload.category.strip()
            else None
        )
        business_types = normalize_business_types(payload.business_types)
        company_id = None
    elif role in (AccountRole.ECOMMERCE, AccountRole.SERVICE):
        category = (
            payload.category.strip()
            if payload.category and payload.category.strip()
            else None
        )
        business_types = []
        company_id = None
    elif role == AccountRole.MUSIC_STORE:
        provider = (
            payload.music_store_provider.strip().lower()
            if payload.music_store_provider
            else ""
        )
        if provider not in MUSIC_STORE_PROVIDERS:
            raise HTTPException(
                status_code=400,
                detail=(
                    "A valid music_store_provider is required when role is 'music_store' "
                    f"({', '.join(MUSIC_STORE_PROVIDERS)})"
                ),
            )
        existing_owner = session.exec(
            select(AccountMetadata).where(
                AccountMetadata.music_store_provider == provider,
                AccountMetadata.firefly_account_id != account_id,
            )
        ).first()
        if existing_owner is not None:
            raise HTTPException(
                status_code=409,
                detail=(
                    f"Music store provider '{provider}' is already assigned to "
                    f"Firefly account #{existing_owner.firefly_account_id}."
                ),
            )
        music_store_provider = provider
        category = None
        business_types = []
        company_id = None
    elif role == AccountRole.PERSON:
        category = None
        business_types = []
        company_id = None
        if "person_id" in payload.model_fields_set:
            if payload.person_id is not None:
                person_override = session.get(Person, payload.person_id)
                if person_override is None:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Person #{payload.person_id} not found",
                    )
                _, currency_code = await resolve_firefly_account_currency(
                    account_id, PersonAccountType.EXPENSE
                )
                existing_any = session.get(PersonAccountLink, account_id)
                if existing_any is not None and existing_any.account_type != PersonAccountType.EXPENSE:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Firefly account #{account_id} is already linked as "
                            f"{existing_any.account_type.value}"
                        ),
                    )
                slot_conflict = session.exec(
                    select(PersonAccountLink).where(
                        PersonAccountLink.person_id == person_override.id,
                        PersonAccountLink.account_type == PersonAccountType.EXPENSE,
                        PersonAccountLink.currency_code == currency_code,
                        PersonAccountLink.firefly_account_id != account_id,
                    )
                ).first()
                if slot_conflict is not None:
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Person '{person_override.display_name}' already has a linked "
                            f"expense account for currency {currency_code}"
                        ),
                    )
                if person_link is None:
                    person_link = PersonAccountLink(
                        firefly_account_id=account_id,
                        person_id=person_override.id,
                        account_type=PersonAccountType.EXPENSE,
                        currency_code=currency_code,
                        created_at=now,
                        updated_at=now,
                    )
                else:
                    person_link.person_id = person_override.id
                    person_link.currency_code = currency_code
                    person_link.updated_at = now
                session.add(person_link)
            elif person_link is not None:
                session.delete(person_link)
                person_link = None
    elif role == AccountRole.UNCLASSIFIED:
        category = None
        business_types = []
        company_id = None

    if role != AccountRole.PERSON and person_link is not None:
        session.delete(person_link)
        person_link = None

    meta = session.get(AccountMetadata, account_id)
    if not meta:
        meta = AccountMetadata(
            firefly_account_id=account_id,
            role=role,
            category=category,
            business_types=business_types,
            company_id=company_id,
            music_store_provider=music_store_provider,
            notes=payload.notes.strip() if payload.notes else None,
            created_at=now,
            updated_at=now,
        )
        session.add(meta)
    else:
        meta.role = role
        meta.category = category
        meta.business_types = business_types
        meta.company_id = company_id
        meta.music_store_provider = music_store_provider
        if payload.notes is not None:
            meta.notes = payload.notes.strip() if payload.notes else None
        meta.updated_at = now
        session.add(meta)

    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        if music_store_provider is not None:
            raise HTTPException(
                status_code=409,
                detail=f"Music store provider '{music_store_provider}' is already assigned to another account.",
            ) from exc
        raise HTTPException(
            status_code=409,
            detail="Account metadata or person link conflicts with an existing record.",
        ) from exc
    session.refresh(meta)
    if person_link is not None:
        session.refresh(person_link)

    resolved = resolve_account_classification(
        meta,
        company_override=company,
        person_link=person_link,
        person_override=person_override,
    )
    return _build_metadata_response(account_id, meta, resolved)

import logging
from typing import Optional, List

import httpx2
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import String, cast, func
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select
from app.core.database import get_session
from app.services.firefly import firefly_client
from app.services.classification import (
    ResolvedAccountClassification,
    resolve_account_classification,
)
from app.models.company import CompanyAccountLink
from app.models.account_metadata import AccountMetadata, AccountRole
from app.models.asset_account import AssetAccountMetadata, AssetAccountType
from app.models.firefly_cache import FireflySyncedSplit
from app.models.person import PersonAccountType
from app.services.people import load_person_link_map
from app.services.vouchers import compute_voucher_balance_status, to_cents

router = APIRouter(prefix="/firefly", tags=["Firefly Sync"])


class FireflyExpenseAccountBrief(BaseModel):
    id: int
    name: str


class FireflyExpenseAccount(BaseModel):
    id: int
    name: str
    active: bool = True
    role: AccountRole = AccountRole.UNCLASSIFIED
    category: Optional[str] = None
    is_inherited_category: bool = False
    business_types: List[str] = []
    inherited_business_types: List[str] = []
    effective_business_types: List[str] = []
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    music_store_provider: Optional[str] = None
    currency_code: Optional[str] = None
    person_id: Optional[int] = None
    person_name: Optional[str] = None


@router.get("/status")
async def get_firefly_status():
    try:
        about = await firefly_client.get_about()
        # /api/v1/about is not a JSON:API resource: fields sit directly under "data".
        version = about.get("data", {}).get("version") or None
        return {
            "connected": True,
            "version": version,
            "url": firefly_client.base_url,
        }
    except Exception as e:
        return {"connected": False, "error": str(e), "url": firefly_client.base_url}


@router.get(
    "/expense-accounts/search",
    response_model=List[FireflyExpenseAccountBrief],
)
async def search_expense_accounts(
    query: str = Query("", description="Search query string"),
    limit: int = Query(20, ge=1, le=50),
):
    """Dedicated type-ahead search endpoint returning brief expense account objects."""
    clean_query = query.strip()
    if not clean_query:
        return []

    try:
        raw_results = await firefly_client.search_expense_accounts(
            query=clean_query, limit=limit
        )
        results: List[FireflyExpenseAccountBrief] = []
        for item in raw_results:
            try:
                attr = item.get("attributes", {})
                if not bool(attr.get("active", True)):
                    continue
                acc_id = int(item.get("id"))
                name = attr.get("name", f"Account #{acc_id}")
                results.append(FireflyExpenseAccountBrief(id=acc_id, name=name))
            except (ValueError, TypeError):
                continue
        results.sort(key=lambda x: x.name.lower())
        return results
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly search error: {str(e)}")


def _build_expense_account(
    acc_id: int,
    attr: dict,
    resolved: ResolvedAccountClassification,
) -> FireflyExpenseAccount:
    return FireflyExpenseAccount(
        id=acc_id,
        name=attr.get("name", f"Account #{acc_id}"),
        active=bool(attr.get("active", True)),
        role=resolved.role,
        category=resolved.category,
        is_inherited_category=resolved.is_inherited_category,
        business_types=resolved.business_types,
        inherited_business_types=resolved.inherited_business_types,
        effective_business_types=resolved.effective_business_types,
        company_id=resolved.company_id,
        company_name=resolved.company_name,
        music_store_provider=resolved.music_store_provider,
        currency_code=attr.get("currency_code"),
        person_id=resolved.person_id,
        person_name=resolved.person_name,
    )


@router.get(
    "/expense-accounts",
    response_model=List[FireflyExpenseAccount],
)
async def list_expense_accounts(session: Session = Depends(get_session)):
    """Unpaginated directory listing of all Firefly expense accounts with metadata & company links."""
    try:
        accounts = await firefly_client.get_all_expense_accounts()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

    metas = session.exec(
        select(AccountMetadata).options(
            selectinload(AccountMetadata.company)
        )
    ).all()
    meta_map = {m.firefly_account_id: m for m in metas}

    links = session.exec(
        select(CompanyAccountLink).options(
            selectinload(CompanyAccountLink.company)
        )
    ).all()
    link_map = {link.firefly_account_id: link for link in links}
    person_link_map = load_person_link_map(session, PersonAccountType.EXPENSE)

    results: List[FireflyExpenseAccount] = []
    for acc in accounts:
        try:
            acc_id = int(acc.get("id"))
            attr = acc.get("attributes", {})
            resolved = resolve_account_classification(
                meta_map.get(acc_id),
                link_map.get(acc_id),
                person_link=person_link_map.get(acc_id),
            )
            results.append(_build_expense_account(acc_id, attr, resolved))
        except (ValueError, TypeError):
            continue
    return results


@router.get(
    "/expense-accounts/{account_id}",
    response_model=FireflyExpenseAccount,
)
async def get_expense_account(
    account_id: int, session: Session = Depends(get_session)
):
    """Fetch single expense account by ID with optional metadata & company link."""
    try:
        acc = await firefly_client.get_expense_account(account_id)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

    if not acc:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly expense account #{account_id} not found",
        )

    attr = acc.get("attributes", {})
    meta = session.exec(
        select(AccountMetadata)
        .where(AccountMetadata.firefly_account_id == account_id)
        .options(selectinload(AccountMetadata.company))
    ).first()

    link = session.exec(
        select(CompanyAccountLink)
        .where(CompanyAccountLink.firefly_account_id == account_id)
        .options(selectinload(CompanyAccountLink.company))
    ).first()
    person_link = load_person_link_map(
        session, PersonAccountType.EXPENSE, account_id=account_id
    ).get(account_id)

    resolved = resolve_account_classification(meta, link, person_link=person_link)
    return _build_expense_account(account_id, attr, resolved)


class FireflyAssetAccount(BaseModel):
    id: int
    name: str
    current_balance: str
    active: bool = True
    include_net_worth: bool = True
    currency_code: Optional[str] = None
    asset_type: AssetAccountType = AssetAccountType.STANDARD
    voucher_unit_value: Optional[float] = None
    default_revenue_account_id: Optional[int] = None
    default_revenue_account_name: Optional[str] = None
    default_recharge_description: Optional[str] = None
    notes: Optional[str] = None
    usable_vouchers: Optional[int] = None
    is_preferred_voucher: bool = False
    is_exact_multiple: bool = True
    balance_discrepancy: float = 0.0


class FireflyRevenueAccountBrief(BaseModel):
    id: int
    name: str
    active: bool = True
    currency_code: Optional[str] = None
    person_id: Optional[int] = None
    person_name: Optional[str] = None


class FireflyLiabilityAccount(BaseModel):
    id: int
    name: str
    active: bool
    currency_code: Optional[str] = None
    liability_type: Optional[str] = None
    current_balance: Optional[str] = None
    person_id: Optional[int] = None
    person_name: Optional[str] = None


@router.get("/liability-accounts", response_model=List[FireflyLiabilityAccount])
async def list_liability_accounts(session: Session = Depends(get_session)):
    """Include inactive liabilities so confirmed associations still have names."""
    try:
        accounts = await firefly_client.get_all_liability_accounts()
    except (httpx2.HTTPError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {exc}") from exc
    person_link_map = load_person_link_map(session, PersonAccountType.LIABILITY)
    try:
        results: List[FireflyLiabilityAccount] = []
        for account in accounts:
            acc_id = int(account["id"])
            attrs = account["attributes"]
            person_link = person_link_map.get(acc_id)
            balance = attrs.get("current_balance")
            results.append(
                FireflyLiabilityAccount(
                    id=acc_id,
                    name=attrs["name"],
                    active=attrs["active"],
                    currency_code=attrs.get("currency_code"),
                    liability_type=attrs.get("liability_type"),
                    current_balance=str(balance) if balance is not None else None,
                    person_id=person_link.person_id if person_link else None,
                    person_name=(
                        person_link.person.display_name
                        if person_link and person_link.person
                        else None
                    ),
                )
            )
        return results
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Invalid Firefly liability account data") from exc


class FireflyCategoryBrief(BaseModel):
    id: int
    name: str


class FireflyTagBrief(BaseModel):
    id: int
    name: str


class FireflyBillBrief(BaseModel):
    id: int
    name: str
    active: bool = True
    amount_min: Optional[str] = None
    amount_max: Optional[str] = None
    currency_code: Optional[str] = None
    repeat_freq: Optional[str] = None


def _mark_preferred_voucher(session: Session, accounts: list[FireflyAssetAccount]) -> None:
    vouchers = [a for a in accounts if a.asset_type == AssetAccountType.MEAL_VOUCHER]
    if not vouchers:
        return
    if len(vouchers) == 1:
        vouchers[0].is_preferred_voucher = True
        return

    source = col(FireflySyncedSplit.firefly_source_account_id)
    timestamp = cast(FireflySyncedSplit.tx_date, String) + " " + func.coalesce(
        FireflySyncedSplit.tx_time, ""
    )
    rows = session.exec(
        select(
            source,
            func.count(col(FireflySyncedSplit.firefly_transaction_id).distinct()),
            func.max(timestamp),
        )
        .where(
            FireflySyncedSplit.tx_type == "withdrawal",
            source.in_([a.id for a in vouchers]),
        )
        .group_by(source)
    )
    usage = {account_id: (count, latest) for account_id, count, latest in rows}
    vouchers.sort(key=lambda a: (a.name.casefold(), a.id))
    preferred = max(vouchers, key=lambda a: usage.get(a.id, (0, "")))
    preferred.is_preferred_voucher = True


@router.get("/asset-accounts", response_model=List[FireflyAssetAccount])
async def list_asset_accounts(session: Session = Depends(get_session)):
    try:
        accounts = await firefly_client.get_all_asset_accounts()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

    metas = session.exec(select(AssetAccountMetadata)).all()
    meta_map = {m.firefly_account_id: m for m in metas}

    rev_name_map: dict[int, str] = {}
    if any(m.default_revenue_account_id for m in metas):
        try:
            rev_accounts = await firefly_client.get_all_revenue_accounts()
            for rev in rev_accounts:
                try:
                    rid = int(rev.get("id"))
                    rev_name_map[rid] = rev.get("attributes", {}).get(
                        "name", f"Revenue #{rid}"
                    )
                except (ValueError, TypeError):
                    continue
        except Exception as exc:
            logging.getLogger(__name__).warning(
                "Failed to resolve default revenue account names from Firefly: %s", exc
            )

    results: List[FireflyAssetAccount] = []
    for acc in accounts:
        try:
            acc_id = int(acc.get("id"))
        except (ValueError, TypeError):
            continue
        attr = acc.get("attributes", {})
        balance_str = str(attr.get("current_balance") or "0")
        meta = meta_map.get(acc_id)

        asset_type = meta.asset_type if meta else AssetAccountType.STANDARD
        unit_val = meta.voucher_unit_value if meta else None
        usable_vouchers: Optional[int] = None
        is_exact_multiple = True
        balance_discrepancy = 0.0

        if (
            asset_type == AssetAccountType.MEAL_VOUCHER
            and unit_val is not None
            and to_cents(unit_val) > 0
        ):
            status = compute_voucher_balance_status(balance_str, unit_val)
            usable_vouchers = status.usable_vouchers
            is_exact_multiple = status.is_exact_multiple
            balance_discrepancy = status.balance_discrepancy

        rev_id = meta.default_revenue_account_id if meta else None
        raw_net_worth = attr.get("include_net_worth")
        include_net_worth = True if raw_net_worth is None else bool(raw_net_worth)
        results.append(
            FireflyAssetAccount(
                id=acc_id,
                name=attr.get("name") or f"Asset #{acc_id}",
                current_balance=balance_str,
                active=bool(attr.get("active", True)),
                include_net_worth=include_net_worth,
                currency_code=attr.get("currency_code"),
                asset_type=asset_type,
                voucher_unit_value=unit_val,
                default_revenue_account_id=rev_id,
                default_revenue_account_name=rev_name_map.get(rev_id) if rev_id else None,
                default_recharge_description=(
                    meta.default_recharge_description if meta else None
                ),
                notes=meta.notes if meta else None,
                usable_vouchers=usable_vouchers,
                is_exact_multiple=is_exact_multiple,
                balance_discrepancy=balance_discrepancy,
            )
        )
    _mark_preferred_voucher(session, results)
    return results


@router.get("/revenue-accounts", response_model=List[FireflyRevenueAccountBrief])
async def list_revenue_accounts(
    include_inactive: bool = Query(False),
    session: Session = Depends(get_session),
):
    try:
        accounts = await firefly_client.get_all_revenue_accounts()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

    person_link_map = load_person_link_map(session, PersonAccountType.REVENUE)
    results: List[FireflyRevenueAccountBrief] = []
    for acc in accounts:
        try:
            attr = acc.get("attributes", {})
            active = bool(attr.get("active", True))
            if not include_inactive and not active:
                continue
            acc_id = int(acc.get("id"))
            person_link = person_link_map.get(acc_id)
            results.append(
                FireflyRevenueAccountBrief(
                    id=acc_id,
                    name=attr.get("name") or f"Revenue #{acc_id}",
                    active=active,
                    currency_code=attr.get("currency_code"),
                    person_id=person_link.person_id if person_link else None,
                    person_name=(
                        person_link.person.display_name
                        if person_link and person_link.person
                        else None
                    ),
                )
            )
        except (ValueError, TypeError):
            continue
    results.sort(key=lambda x: x.name.lower())
    return results


@router.get("/bills", response_model=List[FireflyBillBrief])
async def list_firefly_bills(include_inactive: bool = Query(False)):
    try:
        bills = await firefly_client.get_all_bills()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

    results: List[FireflyBillBrief] = []
    for bill in bills:
        try:
            if not isinstance(bill, dict):
                continue
            raw_attr = bill.get("attributes")
            attr = raw_attr if isinstance(raw_attr, dict) else {}
            active = bool(attr.get("active", True))
            if not include_inactive and not active:
                continue
            bill_id = int(bill.get("id"))
            name = str(attr.get("name") or f"Bill #{bill_id}").strip()
            results.append(
                FireflyBillBrief(
                    id=bill_id,
                    name=name or f"Bill #{bill_id}",
                    active=active,
                    amount_min=(
                        str(attr.get("amount_min"))
                        if attr.get("amount_min") is not None
                        else None
                    ),
                    amount_max=(
                        str(attr.get("amount_max"))
                        if attr.get("amount_max") is not None
                        else None
                    ),
                    currency_code=attr.get("currency_code"),
                    repeat_freq=attr.get("repeat_freq"),
                )
            )
        except (ValueError, TypeError):
            continue
    results.sort(key=lambda b: b.name.lower())
    return results


@router.get("/categories", response_model=List[FireflyCategoryBrief])
async def list_firefly_categories():
    try:
        categories = await firefly_client.get_all_categories()
        results: List[FireflyCategoryBrief] = []
        for cat in categories:
            try:
                if not isinstance(cat, dict):
                    continue
                cat_id = int(cat.get("id"))
                raw_attr = cat.get("attributes")
                attr = raw_attr if isinstance(raw_attr, dict) else {}
                name = str(attr.get("name") or "").strip()
                if not name:
                    continue
                results.append(FireflyCategoryBrief(id=cat_id, name=name))
            except (ValueError, TypeError):
                continue
        results.sort(key=lambda x: x.name.lower())
        return results
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")


@router.get("/tags", response_model=List[FireflyTagBrief])
async def list_firefly_tags():
    try:
        tags = await firefly_client.get_all_tags()
        results: List[FireflyTagBrief] = []
        seen_lower: set[str] = set()
        for tag in tags:
            try:
                if not isinstance(tag, dict):
                    continue
                tag_id = int(tag.get("id"))
                raw_attr = tag.get("attributes")
                attr = raw_attr if isinstance(raw_attr, dict) else {}
                name = str(attr.get("tag") or attr.get("name") or "").strip()
                if not name:
                    continue
                lower_name = name.lower()
                if lower_name in seen_lower:
                    continue
                seen_lower.add(lower_name)
                results.append(FireflyTagBrief(id=tag_id, name=name))
            except (ValueError, TypeError):
                continue
        results.sort(key=lambda x: x.name.lower())
        return results
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Firefly API error: {str(e)}")

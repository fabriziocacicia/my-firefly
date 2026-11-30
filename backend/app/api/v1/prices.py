from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, Response, status
import httpx
from sqlalchemy.orm import selectinload
from sqlmodel import Session, select

from app.core.database import get_session
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import (
    PriceRecord,
    PriceRecordCreate,
    PriceRecordMergeRequest,
    PriceRecordRead,
    PriceRecordUpdate,
    SplitMergeGroup,
)
from app.models.product import Product
from app.services.firefly import firefly_client
from app.services.pricing import compute_deal_analysis, normalize_unit_price

router = APIRouter(prefix="/prices", tags=["Price Intelligence & History"])


def _resolve_normalized_regular_price(
    record: PriceRecord, product: Product
) -> Optional[float]:
    if record.normalized_regular_price is not None:
        return record.normalized_regular_price
    if record.paid_price > 0 and record.normalized_unit_price is not None:
        return round(
            record.regular_price * (record.normalized_unit_price / record.paid_price),
            3,
        )
    if record.quantity is None or record.quantity <= 0:
        return None
    pkg_size = (
        record.package_size
        if record.package_size is not None
        else product.package_size
    )
    return normalize_unit_price(
        price=record.regular_price,
        quantity=record.quantity,
        unit=record.unit or product.default_unit,
        package_size=pkg_size,
    )


def _hydrate_price_metadata(
    session: Session, records: List[PriceRecord]
) -> dict[int, tuple[Optional[str], int, list[float]]]:
    """Maps PriceRecord.id -> (recorded_time, merged_split_count, merged_part_prices)."""
    jids = [r.transaction_journal_id for r in records if r.transaction_journal_id is not None]
    merge_group_ids = [r.merge_group_id for r in records if r.merge_group_id is not None]

    split_by_jid: dict[int, FireflySyncedSplit] = {}
    if jids:
        for sp in session.exec(
            select(FireflySyncedSplit).where(
                FireflySyncedSplit.transaction_journal_id.in_(jids)
            )
        ).all():
            split_by_jid[sp.transaction_journal_id] = sp

    splits_by_group: dict[int, list[FireflySyncedSplit]] = {}
    if merge_group_ids:
        for sp in session.exec(
            select(FireflySyncedSplit)
            .where(FireflySyncedSplit.merge_group_id.in_(merge_group_ids))
            .order_by(FireflySyncedSplit.tx_date.asc(), FireflySyncedSplit.id.asc())
        ).all():
            if sp.merge_group_id is not None:
                splits_by_group.setdefault(sp.merge_group_id, []).append(sp)

    meta: dict[int, tuple[Optional[str], int, list[float]]] = {}
    for r in records:
        if r.id is None:
            continue
        if r.merge_group_id is not None:
            grp_splits = splits_by_group.get(r.merge_group_id, [])
            rec_time = next((sp.tx_time for sp in grp_splits if sp.tx_time), None)
            parts = [round(sp.amount_cents / 100.0, 2) for sp in grp_splits]
            meta[r.id] = (rec_time, len(grp_splits), parts)
        elif r.transaction_journal_id is not None and r.transaction_journal_id in split_by_jid:
            sp = split_by_jid[r.transaction_journal_id]
            meta[r.id] = (sp.tx_time, 0, [])
        else:
            meta[r.id] = (None, 0, [])
    return meta


def _build_price_record_read(
    record: PriceRecord,
    store_name: str,
    meta: dict[int, tuple[Optional[str], int, list[float]]],
) -> PriceRecordRead:
    data = record.model_dump()
    data["product"] = record.product
    data["store_name"] = store_name
    rec_time, split_count, part_prices = meta.get(record.id or -1, (None, 0, []))
    data["recorded_time"] = rec_time
    data["merged_split_count"] = split_count
    data["merged_part_prices"] = part_prices
    return PriceRecordRead(**data)


async def _serialize_price_record(
    record: PriceRecord, session: Optional[Session] = None
) -> PriceRecordRead:
    resolved_names = await firefly_client.resolve_expense_account_names(
        {record.firefly_account_id}
    )
    store_name = resolved_names.get(
        record.firefly_account_id,
        f"Account #{record.firefly_account_id}",
    )
    meta = _hydrate_price_metadata(session, [record]) if session is not None else {}
    return _build_price_record_read(record, store_name, meta)


@router.get("/history/{product_id}")
async def get_product_price_history(
    product_id: int, session: Session = Depends(get_session)
):
    product = session.exec(
        select(Product)
        .where(Product.id == product_id)
        .options(selectinload(Product.brand))
    ).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    records = session.exec(
        select(PriceRecord)
        .where(
            PriceRecord.product_id == product_id,
            PriceRecord.merged_into_group_id.is_(None),
        )
        .options(
            selectinload(PriceRecord.product).selectinload(Product.brand),
            selectinload(PriceRecord.product).selectinload(Product.tags),
        )
        .order_by(PriceRecord.recorded_date.asc(), PriceRecord.id.asc())
    ).all()

    base_payload = {
        "product_id": product.id,
        "product_name": product.name,
        "brand": product.brand.name if product.brand else None,
        "default_unit": product.default_unit,
    }

    if not records:
        return {
            **base_payload,
            "analysis": None,
            "records": [],
        }

    paid_prices = [r.paid_price for r in records]
    reg_prices = [r.regular_price for r in records]
    norm_paid_prices = [
        r.normalized_unit_price
        for r in records
        if r.normalized_unit_price is not None
    ]
    norm_reg_prices = [
        norm_reg
        for r in records
        if (norm_reg := _resolve_normalized_regular_price(r, product)) is not None
    ]
    latest = records[-1]

    analysis = compute_deal_analysis(
        current_price=latest.paid_price,
        regular_price=latest.regular_price,
        history_prices=paid_prices,
        history_regular_prices=reg_prices,
        normalized_current_price=latest.normalized_unit_price,
        normalized_prices=norm_paid_prices,
        normalized_regular_prices=norm_reg_prices,
    )

    account_ids = {r.firefly_account_id for r in records if r.firefly_account_id}
    resolved_names = await firefly_client.resolve_expense_account_names(account_ids)
    meta = _hydrate_price_metadata(session, records)

    serialized_records: List[PriceRecordRead] = [
        _build_price_record_read(
            r,
            resolved_names.get(r.firefly_account_id, f"Account #{r.firefly_account_id}"),
            meta,
        )
        for r in records
    ]

    return {
        **base_payload,
        "analysis": analysis,
        "records": serialized_records,
    }


@router.post("/", response_model=PriceRecordRead, status_code=status.HTTP_201_CREATED)
async def record_price(
    price_in: PriceRecordCreate, session: Session = Depends(get_session)
):
    # 1. Validate product
    product = session.get(Product, price_in.product_id)
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    # 2. Validate Firefly account exists & is active
    try:
        acc = await firefly_client.get_expense_account(price_in.firefly_account_id)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Unable to reach Firefly III to validate expense account: {exc}",
        ) from exc

    if not acc:
        raise HTTPException(
            status_code=404,
            detail=f"Firefly expense account #{price_in.firefly_account_id} not found in Firefly III",
        )
    if not acc.get("attributes", {}).get("active", True):
        raise HTTPException(
            status_code=400,
            detail=f"Firefly expense account #{price_in.firefly_account_id} is inactive",
        )

    effective_unit = price_in.unit or product.default_unit
    effective_pkg_size = (
        price_in.package_size
        if price_in.package_size is not None
        else product.package_size
    )

    norm_price = normalize_unit_price(
        price=price_in.paid_price,
        quantity=price_in.quantity,
        unit=effective_unit,
        package_size=effective_pkg_size,
    )
    norm_reg_price = normalize_unit_price(
        price=price_in.regular_price,
        quantity=price_in.quantity,
        unit=effective_unit,
        package_size=effective_pkg_size,
    )

    price_record = PriceRecord(
        product_id=price_in.product_id,
        firefly_account_id=price_in.firefly_account_id,
        recorded_date=price_in.recorded_date,
        regular_price=price_in.regular_price,
        paid_price=price_in.paid_price,
        is_discount=price_in.is_discount,
        discount_type=price_in.discount_type,
        discount_note=price_in.discount_note,
        quantity=price_in.quantity,
        unit=effective_unit,
        package_size=effective_pkg_size,
        normalized_unit_price=norm_price,
        normalized_regular_price=norm_reg_price,
        firefly_transaction_id=price_in.firefly_transaction_id,
        source_type="manual",
        verification_status="verified",
        notes=price_in.notes,
    )

    session.add(price_record)
    session.commit()

    loaded = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id == price_record.id)
        .options(
            selectinload(PriceRecord.product).selectinload(Product.brand),
            selectinload(PriceRecord.product).selectinload(Product.tags),
        )
    ).first()
    return await _serialize_price_record(loaded, session)


@router.post("/merge", response_model=PriceRecordRead, status_code=status.HTTP_201_CREATED)
async def merge_price_records(
    payload: PriceRecordMergeRequest,
    session: Session = Depends(get_session),
):
    """
    Merges 2+ synced Firefly split PriceRecords for the same product, date, time,
    and store into one logical purchase without modifying Firefly III.
    """
    unique_ids = list(dict.fromkeys(payload.price_record_ids))
    if len(unique_ids) < 2:
        raise HTTPException(
            status_code=422,
            detail="Select at least 2 price records to merge",
        )

    product = session.get(Product, payload.product_id)
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    records = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id.in_(unique_ids))
        .order_by(PriceRecord.recorded_date.asc(), PriceRecord.id.asc())
    ).all()
    if len(records) != len(unique_ids):
        raise HTTPException(status_code=404, detail="One or more price records not found")

    jids: list[int] = []
    for rec in records:
        if rec.product_id != payload.product_id:
            raise HTTPException(
                status_code=422,
                detail="All price records must belong to the selected product",
            )
        if rec.source_type != "firefly_sync" or rec.transaction_journal_id is None:
            raise HTTPException(
                status_code=422,
                detail="Only synced Firefly split records can be merged",
            )
        if rec.merged_into_group_id is not None or rec.merge_group_id is not None:
            raise HTTPException(
                status_code=422,
                detail="One or more price records are already merged",
            )
        jids.append(rec.transaction_journal_id)

    splits = session.exec(
        select(FireflySyncedSplit).where(
            FireflySyncedSplit.transaction_journal_id.in_(jids)
        )
    ).all()
    split_by_jid = {sp.transaction_journal_id: sp for sp in splits}
    if len(split_by_jid) != len(set(jids)):
        raise HTTPException(
            status_code=422,
            detail="Underlying Firefly split metadata is missing for one or more records",
        )

    trip_keys: set[tuple] = set()
    total_cents = 0
    for rec in records:
        assert rec.transaction_journal_id is not None
        sp = split_by_jid[rec.transaction_journal_id]
        if sp.is_ignored:
            raise HTTPException(
                status_code=422,
                detail="Ignored splits cannot be merged",
            )
        if sp.merge_group_id is not None:
            raise HTTPException(
                status_code=422,
                detail="One or more splits already belong to a merge group",
            )
        trip_keys.add((rec.recorded_date, sp.tx_time, rec.firefly_account_id))
        total_cents += sp.amount_cents

    if len(trip_keys) != 1:
        raise HTTPException(
            status_code=422,
            detail="Only splits from the exact same date, time, and store can be merged",
        )

    combined_paid = round(total_cents / 100.0, 2)
    first_rec = records[0]
    is_loose = product.sale_mode == "loose_weight"
    eff_unit = product.default_unit or first_rec.unit or "pcs"
    eff_pkg = product.package_size if product.package_size and product.package_size > 0 else 1.0

    if is_loose:
        qty: Optional[float] = None
        norm_price: Optional[float] = None
        ver_status = "missing"
    else:
        qty = 1.0
        norm_price = normalize_unit_price(
            price=combined_paid,
            quantity=1.0,
            unit=eff_unit,
            package_size=eff_pkg,
        )
        ver_status = "verified"

    group = SplitMergeGroup(product_id=payload.product_id)
    session.add(group)
    session.flush()
    assert group.id is not None

    for rec in records:
        assert rec.transaction_journal_id is not None
        rec.merged_into_group_id = group.id
        session.add(rec)
        sp = split_by_jid[rec.transaction_journal_id]
        sp.merge_group_id = group.id
        session.add(sp)

    merged_record = PriceRecord(
        product_id=payload.product_id,
        firefly_account_id=first_rec.firefly_account_id,
        recorded_date=first_rec.recorded_date,
        regular_price=combined_paid,
        paid_price=combined_paid,
        is_discount=False,
        quantity=qty,
        unit=eff_unit,
        package_size=product.package_size,
        normalized_unit_price=norm_price,
        normalized_regular_price=norm_price,
        firefly_transaction_id=None,
        transaction_journal_id=None,
        source_type="merged_firefly_sync",
        verification_status=ver_status,
        merge_group_id=group.id,
    )
    session.add(merged_record)
    session.commit()

    loaded = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id == merged_record.id)
        .options(
            selectinload(PriceRecord.product).selectinload(Product.brand),
            selectinload(PriceRecord.product).selectinload(Product.tags),
        )
    ).first()
    assert loaded is not None
    return await _serialize_price_record(loaded, session)


@router.delete("/merge/{merge_group_id}", status_code=status.HTTP_204_NO_CONTENT)
def unmerge_price_records(
    merge_group_id: int,
    session: Session = Depends(get_session),
):
    """Dissolves a local split merge group and restores the original member PriceRecords."""
    group = session.get(SplitMergeGroup, merge_group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Merge group not found")

    for sp in session.exec(
        select(FireflySyncedSplit).where(
            FireflySyncedSplit.merge_group_id == merge_group_id
        )
    ).all():
        sp.merge_group_id = None
        session.add(sp)

    for member in session.exec(
        select(PriceRecord).where(
            PriceRecord.merged_into_group_id == merge_group_id
        )
    ).all():
        member.merged_into_group_id = None
        session.add(member)

    for canonical in session.exec(
        select(PriceRecord).where(PriceRecord.merge_group_id == merge_group_id)
    ).all():
        session.delete(canonical)

    session.delete(group)
    session.commit()
    return Response(status_code=204)


@router.patch("/{price_record_id}", response_model=PriceRecordRead)
async def update_price_record(
    price_record_id: int,
    payload: PriceRecordUpdate,
    session: Session = Depends(get_session),
):
    """Locally updates quantity, unit, discount metadata, and verification status without touching Firefly III."""
    record = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id == price_record_id)
        .options(
            selectinload(PriceRecord.product).selectinload(Product.brand),
            selectinload(PriceRecord.product).selectinload(Product.tags),
        )
    ).first()
    if not record:
        raise HTTPException(status_code=404, detail="Price record not found")
    if record.merged_into_group_id is not None:
        raise HTTPException(
            status_code=409,
            detail="Cannot edit a split that belongs to a merged purchase",
        )

    sent = payload.model_fields_set
    if "quantity" in sent and payload.quantity is not None:
        record.quantity = payload.quantity
    if "unit" in sent and payload.unit is not None:
        if payload.unit != record.unit and record.package_size is not None and record.package_size > 1:
            record.package_size = 1.0
        record.unit = payload.unit
    if "notes" in sent:
        record.notes = payload.notes

    if "is_discount" in sent and payload.is_discount is not None:
        record.is_discount = payload.is_discount
        if not payload.is_discount and "regular_price" not in sent:
            record.regular_price = record.paid_price

    if "regular_price" in sent and payload.regular_price is not None:
        record.regular_price = payload.regular_price
        if "is_discount" not in sent:
            record.is_discount = payload.regular_price > record.paid_price

    if record.quantity is None or record.quantity <= 0:
        if payload.confirm_verified:
            raise HTTPException(
                status_code=422,
                detail="Cannot verify a price record without a valid quantity",
            )
        record.normalized_unit_price = None
        record.normalized_regular_price = None
    else:
        eff_pkg_size = (
            record.package_size
            if record.package_size is not None and record.package_size > 0
            else (record.product.package_size if record.product else 1.0)
        )
        eff_unit = record.unit or (record.product.default_unit if record.product else "pcs")
        record.normalized_unit_price = normalize_unit_price(
            price=record.paid_price,
            quantity=record.quantity,
            unit=eff_unit,
            package_size=eff_pkg_size,
        )
        record.normalized_regular_price = normalize_unit_price(
            price=record.regular_price,
            quantity=record.quantity,
            unit=eff_unit,
            package_size=eff_pkg_size,
        )
        if payload.confirm_verified:
            record.verification_status = "verified"

    session.add(record)
    session.commit()

    loaded = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id == record.id)
        .options(
            selectinload(PriceRecord.product).selectinload(Product.brand),
            selectinload(PriceRecord.product).selectinload(Product.tags),
        )
    ).first()
    return await _serialize_price_record(loaded, session)

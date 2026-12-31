from collections.abc import Sequence
from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, Response, status
import httpx
from sqlalchemy.orm import joinedload, selectinload
from sqlmodel import Session, select

from app.core.database import get_session
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import (
    DealAnalysisRead,
    PriceRecord,
    PriceRecordCreate,
    PriceRecordMergeRequest,
    PriceRecordRead,
    PriceRecordUpdate,
    ProductPriceSummary,
    SplitMergeGroup,
)
from app.models.product import Product
from app.services.firefly import firefly_client
from app.services.firefly_backlog import (
    chunked,
    dissolve_merge_groups,
    fetch_splits_by_journal_ids,
)
from app.services.pricing import (
    compute_deal_analysis,
    compute_linked_initial_pricing,
    normalize_unit_price,
    normalized_unit_label,
    recompute_normalized_prices,
)
from app.services.refund_eligibility import (
    PurchasePrice,
    is_visible_purchase_price,
    refund_adjusted_price,
    refund_merge_groups,
)
from app.services.receipt_refunds import ReceiptRefunds, receipt_refunds

router = APIRouter(prefix="/prices", tags=["Price Intelligence & History"])


def _price_record_loader_options():
    return [
        joinedload(PriceRecord.receipt_item),
        selectinload(PriceRecord.product).selectinload(Product.brand),
        selectinload(PriceRecord.product).selectinload(Product.tags),
    ]


def _resolve_normalized_regular_price(
    record: PriceRecord, product: Product, price: PurchasePrice
) -> Optional[float]:
    if price.normalized_regular_price is not None:
        return price.normalized_regular_price
    if price.paid_price > 0 and price.normalized_unit_price is not None:
        return round(
            price.regular_price * (price.normalized_unit_price / price.paid_price),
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
        price=price.regular_price,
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

    split_by_jid = {
        sp.transaction_journal_id: sp
        for sp in fetch_splits_by_journal_ids(session, jids)
    }

    splits_by_group: dict[int, list[FireflySyncedSplit]] = {}
    for batch in chunked(list(dict.fromkeys(merge_group_ids))):
        for sp in session.exec(
            select(FireflySyncedSplit)
            .where(FireflySyncedSplit.merge_group_id.in_(batch))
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
    price: Optional[PurchasePrice] = None,
    net_refund_cents: int = 0,
) -> PriceRecordRead:
    data = record.model_dump()
    if record.receipt_item is not None:
        data["receipt_line_total"] = round(record.receipt_item.line_total - net_refund_cents / 100, 2)
    if price is not None:
        data.update(
            paid_price=price.paid_price,
            regular_price=price.regular_price,
            normalized_unit_price=price.normalized_unit_price,
            normalized_regular_price=price.normalized_regular_price,
        )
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


def _compute_product_price_analysis(
    product: Product,
    records: Sequence[PriceRecord],
    refunds: ReceiptRefunds,
) -> tuple[list[PurchasePrice], dict]:
    prices = [refund_adjusted_price(r, refunds) for r in records]
    paid_prices = [p.paid_price for p in prices]
    reg_prices = [p.regular_price for p in prices]
    norm_paid_prices = [
        p.normalized_unit_price
        for p in prices
        if p.normalized_unit_price is not None
    ]
    norm_reg_prices = [
        norm_reg
        for r, p in zip(records, prices)
        if (norm_reg := _resolve_normalized_regular_price(r, product, p)) is not None
    ]
    latest = prices[-1]
    analysis = compute_deal_analysis(
        current_price=latest.paid_price,
        regular_price=latest.regular_price,
        history_prices=paid_prices,
        history_regular_prices=reg_prices,
        normalized_current_price=latest.normalized_unit_price,
        normalized_prices=norm_paid_prices,
        normalized_regular_prices=norm_reg_prices,
    )
    return prices, analysis


@router.get("/summary", response_model=list[ProductPriceSummary])
def get_product_price_summaries(session: Session = Depends(get_session)):
    products = session.exec(select(Product).order_by(Product.id.asc())).all()
    refunds = receipt_refunds(session)
    visible_records = session.exec(
        select(PriceRecord)
        .where(is_visible_purchase_price(refunds))
        .order_by(
            PriceRecord.product_id.asc(),
            PriceRecord.recorded_date.asc(),
            PriceRecord.id.asc(),
        )
    ).all()

    records_by_product: dict[int, list[PriceRecord]] = {}
    for rec in visible_records:
        records_by_product.setdefault(rec.product_id, []).append(rec)

    summaries: list[ProductPriceSummary] = []
    for product in products:
        if product.id is None:
            continue
        prod_records = records_by_product.get(product.id, [])
        if not prod_records:
            summaries.append(
                ProductPriceSummary(
                    product_id=product.id,
                    record_count=0,
                    normalized_unit_label=normalized_unit_label(product.default_unit),
                )
            )
            continue

        prices, analysis_dict = _compute_product_price_analysis(
            product, prod_records, refunds
        )
        latest_rec = prod_records[-1]
        latest_price = prices[-1]
        summaries.append(
            ProductPriceSummary(
                product_id=product.id,
                record_count=len(prod_records),
                latest_recorded_date=latest_rec.recorded_date,
                latest_paid_price=latest_price.paid_price,
                latest_normalized_unit_price=latest_price.normalized_unit_price,
                normalized_unit_label=normalized_unit_label(latest_rec.unit or product.default_unit),
                analysis=DealAnalysisRead(**analysis_dict),
            )
        )
    return summaries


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

    refunds = receipt_refunds(session)
    records = session.exec(
        select(PriceRecord)
        .where(
            PriceRecord.product_id == product_id,
            is_visible_purchase_price(refunds),
        )
        .options(*_price_record_loader_options())
        .order_by(PriceRecord.recorded_date.asc(), PriceRecord.id.asc())
    ).all()

    base_payload = {
        "product_id": product.id,
        "product_name": product.name,
        "brand": product.brand.name if product.brand else None,
        "default_unit": product.default_unit,
        "refund_merge_groups": refund_merge_groups(session, product_id),
    }

    if not records:
        return {
            **base_payload,
            "analysis": None,
            "records": [],
        }

    prices, analysis = _compute_product_price_analysis(product, records, refunds)

    account_ids = {r.firefly_account_id for r in records if r.firefly_account_id}
    resolved_names = await firefly_client.resolve_expense_account_names(account_ids)
    meta = _hydrate_price_metadata(session, records)

    serialized_records: List[PriceRecordRead] = [
        _build_price_record_read(
            r,
            resolved_names.get(r.firefly_account_id, f"Account #{r.firefly_account_id}"),
            meta,
            p,
            net_refund_cents=(
                refunds.line_net_cents.get(r.receipt_item_id, 0) if r.receipt_item_id is not None else 0
            ),
        )
        for r, p in zip(records, prices)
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
        .options(*_price_record_loader_options())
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

    records: list[PriceRecord] = []
    for batch in chunked(unique_ids):
        records.extend(
            session.exec(
                select(PriceRecord).where(PriceRecord.id.in_(batch))
            ).all()
        )
    records.sort(key=lambda r: (r.recorded_date, r.id or 0))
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

    splits = fetch_splits_by_journal_ids(session, jids)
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
    eff_unit = product.default_unit or first_rec.unit or "pcs"
    qty, norm_price, ver_status = compute_linked_initial_pricing(
        combined_paid, product.sale_mode, eff_unit, product.package_size
    )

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
        .options(*_price_record_loader_options())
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

    dissolve_merge_groups(session, {merge_group_id})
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
        .options(*_price_record_loader_options())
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
        paid, regular, quantity = record.paid_price, record.regular_price, record.quantity
        line = record.receipt_item
        if line is not None:
            # Receipt prices are rates per original unit, unlike manual and synced totals.
            if quantity == line.quantity:
                quantity = 1.0
            else:
                paid = line.line_total
                regular = record.regular_price * line.quantity if record.is_discount else paid
        record.normalized_unit_price, record.normalized_regular_price = (
            recompute_normalized_prices(
                paid_price=paid,
                regular_price=regular,
                quantity=quantity,
                unit=record.unit,
                package_size=record.package_size,
                fallback_unit=record.product.default_unit if record.product else "pcs",
                fallback_package_size=record.product.package_size if record.product else 1.0,
            )
        )
        if payload.confirm_verified:
            record.verification_status = "verified"

    session.add(record)
    session.commit()

    loaded = session.exec(
        select(PriceRecord)
        .where(PriceRecord.id == record.id)
        .options(*_price_record_loader_options())
    ).first()
    return await _serialize_price_record(loaded, session)

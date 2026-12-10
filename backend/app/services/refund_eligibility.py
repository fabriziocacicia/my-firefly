from dataclasses import dataclass

from sqlalchemy import ColumnElement, SQLColumnExpression, func
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.firefly_backlog_schemas import OrphanPrice, OrphanPriceLine, RefundReviewCase
from app.models.price import PriceRecord, SplitMergeGroup
from app.models.product import Product
from app.models.receipt import ReceiptItemJournal, RetiredReceiptPush
from app.services.receipt_refunds import ReceiptRefunds, orphan_price_groups


def _mapped_endpoint() -> ColumnElement[bool]:
    liability = col(RefundAccountMapping.liability_account_id)
    return (liability == col(FireflySyncedSplit.firefly_expense_account_id)) | (
        liability == col(FireflySyncedSplit.firefly_source_account_id)
    )


def _is_refund_movement() -> ColumnElement[bool]:
    return select(RefundAccountMapping.liability_account_id).where(_mapped_endpoint()).exists()


def _in_refund_merge(group_id: SQLColumnExpression[int | None]) -> ColumnElement[bool]:
    member_group = col(FireflySyncedSplit.merge_group_id)
    affected = (
        select(member_group).join(RefundAccountMapping, _mapped_endpoint())
        .where(member_group.is_not(None))
    )
    return group_id.is_not(None) & group_id.in_(affected)


def refund_merge_groups(session: Session, product_id: int | None = None):
    """Compare every original member with its observed destination, including missing journals."""
    group_id = col(SplitMergeGroup.id)
    liability = col(RefundAccountMapping.liability_account_id)
    query = (
        select(group_id, func.count(), func.count(liability), func.count(liability.distinct()))
        .select_from(SplitMergeGroup)
        .outerjoin(PriceRecord, col(PriceRecord.merged_into_group_id) == group_id)
        .outerjoin(FireflySyncedSplit,
                   (col(FireflySyncedSplit.transaction_journal_id) == col(PriceRecord.transaction_journal_id))
                   & (col(FireflySyncedSplit.merge_group_id) == group_id))
        .outerjoin(RefundAccountMapping, liability == col(FireflySyncedSplit.firefly_expense_account_id))
        .where(_in_refund_merge(group_id))
        .group_by(group_id).order_by(group_id)
    )
    if product_id is not None:
        query = query.where(SplitMergeGroup.product_id == product_id)
    return [
        {"merge_group_id": gid, "status": "returned" if total >= 2 and redirected == total and accounts == 1 else "needs_review"}
        for gid, total, redirected, accounts in session.exec(query)
    ]


def refund_review_cases(session: Session, receipts: ReceiptRefunds) -> list[RefundReviewCase]:
    cases = list(receipts.cases)
    partial = {g["merge_group_id"] for g in refund_merge_groups(session) if g["status"] == "needs_review"}
    if partial:
        rows = session.exec(select(PriceRecord).where(col(PriceRecord.merged_into_group_id).in_(partial))
                            .order_by(col(PriceRecord.transaction_journal_id))).all()
        for gid in sorted(partial):
            members = [r for r in rows if r.merged_into_group_id == gid]
            cases.append(RefundReviewCase(
                kind="partial_merge", merge_group_id=gid, description="Incomplete voucher/card return",
                journal_ids=[r.transaction_journal_id for r in members if r.transaction_journal_id is not None],
                purchase_date=members[0].recorded_date if members else None,
                store_account_id=members[0].firefly_account_id if members else None,
                amount=round(sum(r.paid_price for r in members), 2) if members else None,
            ))
    cases.extend(_orphan_price_cases(session))
    return sorted(cases, key=lambda case: (case.kind, case.journal_ids, case.receipt_item_id or 0, case.merge_group_id or 0,
                                           [price.price_record_id for price in case.prices]))


def _orphan_price_cases(session: Session) -> list[RefundReviewCase]:
    groups = orphan_price_groups(session)
    names = dict(session.exec(select(Product.id, Product.name).where(
        col(Product.id).in_({group.key[2] for group in groups})
    )).all())
    return [RefundReviewCase(
        kind="orphan_price", journal_ids=[], store_account_id=group.key[0], purchase_date=group.key[1],
        description=names[group.key[2]],
        lines=[OrphanPriceLine(receipt_id=line.receipt_id, receipt_item_id=line.id, paid_price=line.paid_price)
               for line in sorted(group.lines, key=lambda line: line.id)],
        prices=[OrphanPrice(price_record_id=price.id, paid_price=price.paid_price,
                            verification_status=price.verification_status, notes=price.notes)
                for price in group.prices],
        orphan_count=len(group.prices) - len(group.lines),
    ) for group in groups]


def is_excluded_purchase_split(receipts: ReceiptRefunds) -> ColumnElement[bool]:
    return (
        _is_refund_movement()
        | _in_refund_merge(col(FireflySyncedSplit.merge_group_id))
        | col(FireflySyncedSplit.transaction_journal_id).in_(receipts.suspended_journals)
        | col(FireflySyncedSplit.firefly_transaction_id).in_(select(RetiredReceiptPush.firefly_transaction_id))
    )


def is_visible_purchase_price(receipts: ReceiptRefunds) -> ColumnElement[bool]:
    excluded_journal = select(FireflySyncedSplit.id).where(
        col(FireflySyncedSplit.transaction_journal_id) == col(PriceRecord.transaction_journal_id),
        is_excluded_purchase_split(receipts),
    ).exists()
    line_id = col(PriceRecord.receipt_item_id)
    journal_id = col(PriceRecord.transaction_journal_id)
    group_id = col(PriceRecord.firefly_transaction_id)
    # A cached copy is not another price point when the line already owns its receipt observation.
    receipt_priced_journals = (
        select(ReceiptItemJournal.transaction_journal_id)
        .join(PriceRecord, line_id == col(ReceiptItemJournal.receipt_item_id))
        .where(PriceRecord.source_type == "receipt")
    )
    return (
        col(PriceRecord.merged_into_group_id).is_(None)
        & ~_in_refund_merge(col(PriceRecord.merge_group_id))
        & ((col(PriceRecord.source_type) != "firefly_sync")
           | (~excluded_journal
              & (group_id.is_(None) | group_id.not_in(select(RetiredReceiptPush.firefly_transaction_id)))
              & (journal_id.is_(None) | (journal_id.not_in(receipt_priced_journals)
                                        & journal_id.not_in(receipts.duplicate_price_journals)))))
        & ((col(PriceRecord.source_type) != "receipt") | ((line_id.is_(None) | line_id.not_in(receipts.affected_lines))
                                                        & col(PriceRecord.id).not_in(receipts.legacy_price_ids)))
    )


@dataclass(frozen=True)
class PurchasePrice:
    paid_price: float
    regular_price: float
    normalized_unit_price: float | None
    normalized_regular_price: float | None


def refund_adjusted_price(record: PriceRecord, receipts: ReceiptRefunds) -> PurchasePrice:
    """The price a purchase is counted at once its confirmed partial refunds apply; the row is never changed."""
    stored = PurchasePrice(record.paid_price, record.regular_price, record.normalized_unit_price,
                           record.normalized_regular_price)
    paid = None
    if record.source_type == "receipt":
        paid = receipts.line_paid_prices.get(record.receipt_item_id)
    elif record.source_type == "firefly_sync":
        cents = receipts.purchase_paid_cents.get(record.transaction_journal_id)
        if cents is not None:
            paid = round(cents / 100, 2)
    if paid is None or record.paid_price <= 0:
        return stored
    ratio = paid / record.paid_price
    normalized = None if record.normalized_unit_price is None else round(record.normalized_unit_price * ratio, 3)
    if record.is_discount:
        return PurchasePrice(paid, record.regular_price, normalized, record.normalized_regular_price)
    return PurchasePrice(paid, paid, normalized, normalized)

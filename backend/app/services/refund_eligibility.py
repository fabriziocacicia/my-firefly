from sqlalchemy import ColumnElement, SQLColumnExpression, func
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup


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


def is_excluded_purchase_split() -> ColumnElement[bool]:
    return _is_refund_movement() | _in_refund_merge(col(FireflySyncedSplit.merge_group_id))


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


def is_visible_purchase_price() -> ColumnElement[bool]:
    refund_journal = select(FireflySyncedSplit.id).where(
        col(FireflySyncedSplit.transaction_journal_id) == col(PriceRecord.transaction_journal_id),
        _is_refund_movement(),
    ).exists()
    return (
        col(PriceRecord.merged_into_group_id).is_(None)
        & ~_in_refund_merge(col(PriceRecord.merge_group_id))
        & ((col(PriceRecord.source_type) != "firefly_sync") | ~refund_journal)
    )

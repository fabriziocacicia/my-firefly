from sqlalchemy import ColumnElement, SQLColumnExpression, func
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup
from app.models.receipt import Receipt, ReceiptItem, ReceiptItemJournal, RetiredReceiptPush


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


def _current_receipt_group(group_id: SQLColumnExpression[int]) -> ColumnElement[bool]:
    return (group_id == col(Receipt.firefly_transaction_id)) | (group_id == col(Receipt.firefly_voucher_transaction_id))


def affected_receipt_item_ids(*, partial_only: bool = False):
    """Suspend a line once any of its current journals is observed going to a mapped liability."""
    group_id = col(ReceiptItemJournal.firefly_transaction_id)
    liability = col(RefundAccountMapping.liability_account_id)
    query = (
        select(col(ReceiptItemJournal.receipt_item_id))
        .join(ReceiptItem, col(ReceiptItem.id) == col(ReceiptItemJournal.receipt_item_id))
        .join(Receipt, col(Receipt.id) == col(ReceiptItem.receipt_id))
        .outerjoin(FireflySyncedSplit,
                   (col(FireflySyncedSplit.transaction_journal_id) == col(ReceiptItemJournal.transaction_journal_id))
                   & (col(FireflySyncedSplit.firefly_transaction_id) == group_id))
        .outerjoin(RefundAccountMapping, liability == col(FireflySyncedSplit.firefly_expense_account_id))
        .where(_current_receipt_group(group_id))
        .group_by(col(ReceiptItemJournal.receipt_item_id))
        .having(func.count(liability) > 0)
    )
    if partial_only:
        expected = func.max(col(ReceiptItemJournal.expected_line_journals))
        query = query.having(expected.is_(None) | (func.count(liability) != expected)
                             | (func.count(liability) < func.count()) | (func.count(liability.distinct()) > 1))
    return query


def receipt_refund_review_count(session: Session) -> int:
    partial_lines = select(func.count()).select_from(affected_receipt_item_ids(partial_only=True).subquery())
    group_id = col(FireflySyncedSplit.firefly_transaction_id)
    journal_id = col(ReceiptItemJournal.transaction_journal_id)
    unassigned = (
        select(func.count()).select_from(FireflySyncedSplit)
        .join(RefundAccountMapping,
              col(RefundAccountMapping.liability_account_id) == col(FireflySyncedSplit.firefly_expense_account_id))
        .outerjoin(ReceiptItemJournal, (journal_id == col(FireflySyncedSplit.transaction_journal_id))
                   & (col(ReceiptItemJournal.firefly_transaction_id) == group_id))
        .where(journal_id.is_(None), select(Receipt.id).where(_current_receipt_group(group_id)).exists())
    )
    return session.exec(partial_lines).one() + session.exec(unassigned).one()


def is_excluded_purchase_split() -> ColumnElement[bool]:
    suspended_journals = select(ReceiptItemJournal.transaction_journal_id).where(
        col(ReceiptItemJournal.receipt_item_id).in_(affected_receipt_item_ids())
    )
    return (
        _is_refund_movement()
        | _in_refund_merge(col(FireflySyncedSplit.merge_group_id))
        | col(FireflySyncedSplit.transaction_journal_id).in_(suspended_journals)
        | col(FireflySyncedSplit.firefly_transaction_id).in_(select(RetiredReceiptPush.firefly_transaction_id))
    )


def is_visible_purchase_price() -> ColumnElement[bool]:
    excluded_journal = select(FireflySyncedSplit.id).where(
        col(FireflySyncedSplit.transaction_journal_id) == col(PriceRecord.transaction_journal_id),
        is_excluded_purchase_split(),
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
              & (journal_id.is_(None) | journal_id.not_in(receipt_priced_journals))))
        & ((col(PriceRecord.source_type) != "receipt") | line_id.is_(None) | line_id.not_in(affected_receipt_item_ids()))
    )

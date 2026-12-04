import logging
from dataclasses import dataclass, field

from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord
from app.models.receipt import Receipt, ReceiptItemJournal
from app.services.firefly_backlog import chunked

logger = logging.getLogger(__name__)


@dataclass
class FireflyDeletions:
    journals: set[int] = field(default_factory=set)
    groups: set[int] = field(default_factory=set)


def forget_deleted_journals(session: Session, journal_ids: set[int]) -> None:
    """Stage removal of unmerged cached journals and their derived prices and links."""
    gone: list[int] = []
    for batch in chunked(sorted(journal_ids)):
        for split in session.exec(select(FireflySyncedSplit).where(
            col(FireflySyncedSplit.transaction_journal_id).in_(batch),
            col(FireflySyncedSplit.merge_group_id).is_(None),
        )):
            gone.append(split.transaction_journal_id)
            session.delete(split)
    for batch in chunked(gone):
        for price in session.exec(select(PriceRecord).where(col(PriceRecord.transaction_journal_id).in_(batch))):
            session.delete(price)
        for link in session.exec(select(ReceiptItemJournal).where(
            col(ReceiptItemJournal.transaction_journal_id).in_(batch)
        )):
            session.delete(link)
    if gone:
        logger.warning("Removing %d cached journals deleted in Firefly: %s", len(gone), gone)


def mirror_firefly_deletions(session: Session, deleted: FireflyDeletions) -> None:
    """Stage journal and basic receipt removals without committing.

    Endpoint activation waits for attachment, retired-push and legacy-price cleanup.
    """
    forget_deleted_journals(session, deleted.journals)
    receipts: dict[int | None, Receipt] = {}
    for batch in chunked(sorted(deleted.groups)):
        for receipt in session.exec(select(Receipt).where(
            col(Receipt.firefly_transaction_id).in_(batch)
            | col(Receipt.firefly_voucher_transaction_id).in_(batch),
        ).options(selectinload(Receipt.items))):
            groups = {
                gid for gid in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id)
                if gid is not None
            }
            if groups and groups <= deleted.groups:
                receipts[receipt.id] = receipt
    if not receipts:
        return

    items = [item for receipt in receipts.values() for item in receipt.items]
    for batch in chunked([item.id for item in items]):
        for price in session.exec(select(PriceRecord).where(col(PriceRecord.receipt_item_id).in_(batch))):
            session.delete(price)
        for link in session.exec(select(ReceiptItemJournal).where(col(ReceiptItemJournal.receipt_item_id).in_(batch))):
            session.delete(link)
    session.flush()
    for item in items:
        session.delete(item)
    session.flush()

    for receipt in receipts.values():
        logger.info(
            "Staging receipt deletion: receipt_id=%s store_account_id=%s purchase_date=%s "
            "lines_removed=%d total_before=%.2f total_after=0.00",
            receipt.id, receipt.firefly_account_id, receipt.purchase_date,
            len(receipt.items), receipt.total_amount,
        )
        # Flushed child deletes do not clear an already loaded ORM collection.
        session.expire(receipt, ["items"])
        session.delete(receipt)

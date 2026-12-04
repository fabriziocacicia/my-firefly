import logging
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.core.config import settings
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord
from app.models.receipt import Receipt, ReceiptAttachment, ReceiptItemJournal, RetiredReceiptPush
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


def mirror_firefly_deletions(session: Session, deleted: FireflyDeletions) -> set[str]:
    """Stage journal and basic receipt removals without committing.

    A removed receipt takes its retired pushes and the cached copies of their groups
    along. Returns the stored paths of removed attachments; after committing, pass them
    to `remove_unreferenced_attachment_files`. Endpoint activation waits for
    legacy-price cleanup.
    """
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
    retired = [
        push for batch in chunked(list(receipts))
        for push in session.exec(select(RetiredReceiptPush).where(col(RetiredReceiptPush.receipt_id).in_(batch)))
    ]
    retired_journals = {
        jid for batch in chunked(sorted(push.firefly_transaction_id for push in retired))
        for jid in session.exec(select(FireflySyncedSplit.transaction_journal_id).where(
            col(FireflySyncedSplit.firefly_transaction_id).in_(batch),
        ))
    }
    # Without their retired pushes, cached copies would become standalone purchases.
    forget_deleted_journals(session, deleted.journals | retired_journals)
    if not receipts:
        return set()

    items = [item for receipt in receipts.values() for item in receipt.items]
    for batch in chunked([item.id for item in items]):
        for price in session.exec(select(PriceRecord).where(col(PriceRecord.receipt_item_id).in_(batch))):
            session.delete(price)
        for link in session.exec(select(ReceiptItemJournal).where(col(ReceiptItemJournal.receipt_item_id).in_(batch))):
            session.delete(link)
    stored_paths: set[str] = set()
    for batch in chunked(list(receipts)):
        for attachment in session.exec(select(ReceiptAttachment).where(col(ReceiptAttachment.receipt_id).in_(batch))):
            stored_paths.add(attachment.stored_path)
            session.delete(attachment)
    for push in retired:
        session.delete(push)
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
    return stored_paths


def remove_unreferenced_attachment_files(session: Session, stored_paths: set[str]) -> None:
    """Unlink attachment files no remaining attachment row references.

    Call only after committing the attachment deletions. The check and the unlinks run
    under SQLite's write lock (`BEGIN IMMEDIATE`), which uploads also hold from their
    receipt check through their attachment commit, so a file cannot be removed while
    an upload is reusing it. Without the lock nothing is removed.
    """
    if not stored_paths:
        return
    if session.in_transaction():
        raise RuntimeError("Commit attachment deletions before removing their files")
    try:
        session.connection().exec_driver_sql("BEGIN IMMEDIATE")
    except OperationalError as exc:
        session.rollback()
        logger.warning("Storage lock unavailable; keeping attachment files %s: %s", sorted(stored_paths), exc.orig)
        return
    try:
        referenced: set[str] = set()
        for batch in chunked(sorted(stored_paths)):
            referenced.update(session.exec(select(ReceiptAttachment.stored_path).where(
                col(ReceiptAttachment.stored_path).in_(batch),
            )))
        storage_root = Path(settings.STORAGE_DIR).resolve()
        for stored_path in sorted(stored_paths - referenced):
            file_path = (storage_root / stored_path).resolve()
            if storage_root not in file_path.parents:
                logger.warning("Skipping attachment path outside storage: %s", stored_path)
                continue
            try:
                file_path.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("Could not remove attachment file %s: %s", stored_path, exc)
    finally:
        session.rollback()

import logging
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy.exc import OperationalError, SQLAlchemyError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.core.config import settings
from app.models.firefly_cache import FireflySyncedSplit
from app.models.music_order import MusicOrder
from app.models.price import PriceRecord
from app.models.receipt import Receipt, ReceiptAttachment, ReceiptItemJournal, RetiredReceiptPush
from app.services.firefly_backlog import chunked, dissolve_merge_groups, fetch_splits_by_journal_ids
from app.services.receipt_refunds import legacy_price_cohorts

logger = logging.getLogger(__name__)


@dataclass
class FireflyDeletions:
    journals: set[int] = field(default_factory=set)
    groups: set[int] = field(default_factory=set)


def forget_deleted_journals(session: Session, journal_ids: set[int]) -> None:
    """Restore surviving merge members and stage removal of deleted journals, prices and links."""
    splits = fetch_splits_by_journal_ids(session, sorted(journal_ids))
    merge_ids = {split.merge_group_id for split in splits if split.merge_group_id is not None}
    if merge_ids:
        dissolve_merge_groups(session, merge_ids)
        for merge_id in sorted(merge_ids):
            logger.info("Staging merge dissolution: merge_group_id=%s", merge_id)

    gone: list[int] = []
    for split in splits:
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


def _remove_legacy_prices(session: Session, removed: set[int]) -> None:
    """Stage removal of unlinked receipt prices whose whole cohort of lines is removed.

    Run before the linked prices are staged for deletion: once flushed, their lines
    would look unpriced. Whole receipts are removed, so a cohort whose lines all sit on
    one receipt goes entirely and the #53 single-receipt rule needs no separate branch.
    """
    cohorts = {
        cohort.key: cohort for batch in chunked(sorted(removed))
        for cohort in legacy_price_cohorts(session, set(batch))[1]
    }
    for cohort in cohorts.values():
        count = sum(line.id in removed for line in cohort.lines)
        if not count:
            continue
        if count == len(cohort.lines) == len(cohort.prices):
            for price in cohort.prices:
                session.delete(price)
            continue
        price_ids = sorted(price.id for price in cohort.prices)
        for price_id in price_ids:
            logger.warning(
                "Keeping legacy price %s: cohort prices %s cannot be matched to the removed lines "
                "(%d of %d unpriced lines removed)", price_id, price_ids, count, len(cohort.lines),
            )


def mirror_firefly_deletions(session: Session, deleted: FireflyDeletions) -> set[str]:
    """Stage merge dissolution, journal cleanup and whole-receipt removal without committing.

    A removed receipt takes its retired pushes and the cached copies of their groups
    along, and its legacy prices when their owner is certain. Returns the stored paths
    of removed attachments; after committing, pass them to
    `remove_unreferenced_attachment_files`. Full syncs and refund-account history reads
    call it; receipts with only some groups deleted are left untouched.
    A group a forced re-push is retiring was deleted by the companion, not the user, so
    its receipt stays.
    """
    user_deleted = deleted.groups - {
        gid for batch in chunked(sorted(deleted.groups))
        for gid in session.exec(select(RetiredReceiptPush.firefly_transaction_id).where(
            col(RetiredReceiptPush.firefly_transaction_id).in_(batch),
        ))
    }
    receipts: dict[int | None, Receipt] = {}
    for batch in chunked(sorted(user_deleted)):
        for receipt in session.exec(select(Receipt).where(
            col(Receipt.firefly_transaction_id).in_(batch)
            | col(Receipt.firefly_voucher_transaction_id).in_(batch),
        ).options(selectinload(Receipt.items))):
            groups = {
                gid for gid in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id)
                if gid is not None
            }
            if groups and groups <= user_deleted:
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
    for batch in chunked(sorted(user_deleted)):
        for music_order in session.exec(
            select(MusicOrder)
            .where(col(MusicOrder.firefly_transaction_id).in_(batch))
            .options(selectinload(MusicOrder.tracks))
        ):
            for track in list(music_order.tracks):
                session.delete(track)
            session.flush()
            session.expire(music_order, ["tracks"])
            session.delete(music_order)
    if not receipts:
        return set()

    items = [item for receipt in receipts.values() for item in receipt.items]
    _remove_legacy_prices(session, {item.id for item in items if item.id is not None})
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
    an upload is reusing it. Without the lock, or when the reference check fails, nothing
    is removed and a warning is logged: the deletions are already committed.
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
    except SQLAlchemyError as exc:
        session.rollback()
        logger.warning(
            "Attachment cleanup database operation failed; keeping attachment files %s: %s",
            sorted(stored_paths), getattr(exc, "orig", None) or exc,
        )
        return
    try:
        referenced: set[str] = set()
        try:
            for batch in chunked(sorted(stored_paths)):
                referenced.update(session.exec(select(ReceiptAttachment.stored_path).where(
                    col(ReceiptAttachment.stored_path).in_(batch),
                )))
        except SQLAlchemyError as exc:
            logger.warning("Could not check attachment references; keeping attachment files %s: %s",
                           sorted(stored_paths), getattr(exc, "orig", None) or exc)
            return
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

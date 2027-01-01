import asyncio
import json
from collections.abc import Iterable, Sequence
from datetime import date, datetime, timedelta, timezone

import httpx2
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.music_order import MusicOrder
from app.models.receipt import Receipt, RetiredReceiptPush
from app.services.firefly import FireflyClient, firefly_client
from app.services.firefly_backlog import chunked, fetch_splits_by_journal_ids
from app.services.firefly_deletions import (
    FireflyDeletions,
    mirror_firefly_deletions,
    remove_unreferenced_attachment_files,
)
from app.services.firefly_transaction_utils import (
    JournalRows,
    index_journals,
    parse_amount_cents,
    parse_id,
    parse_transaction_date,
    parse_transaction_time,
)

firefly_account_sync_lock = asyncio.Lock()


def _cached_journals_to_refresh():
    group_id = col(FireflySyncedSplit.firefly_transaction_id)
    return select(FireflySyncedSplit.transaction_journal_id, group_id).where(
        group_id.not_in(select(RetiredReceiptPush.firefly_transaction_id))
    )


async def _refresh_missing_groups(
    client: FireflyClient, session: Session, incoming: JournalRows, cached_ids: Iterable[tuple[int, int]],
    liability_ids: set[int], group_ids: Iterable[int] = (),
) -> FireflyDeletions:
    """Re-read absent journals and extra groups; only a 404 confirms a whole group gone.

    Every cached journal of a confirmed group counts as deleted, including journals
    outside the caller's read scope.
    """
    missing: dict[int, set[int]] = {gid: set() for gid in sorted(group_ids)}
    for jid, gid in cached_ids:
        if jid not in incoming:
            missing.setdefault(gid, set()).add(jid)
    deleted = FireflyDeletions()
    for gid, jids in missing.items():
        group = await client.get_transaction_by_id(gid)
        if group is None:
            deleted.journals.update(jids)
            deleted.groups.add(gid)
            continue
        if str(group.get("id")) != str(gid):
            raise RuntimeError(f"Firefly returned another group for transaction group {gid}")
        rows = index_journals([group], require_direction=True)
        deleted.journals.update(jids - rows.keys())
        for jid, row in rows.items():
            if jid in incoming or jid in jids or _in_sync_scope(row[1], liability_ids):
                incoming[jid] = row
    for batch in chunked(sorted(deleted.groups)):
        deleted.journals.update(session.exec(select(FireflySyncedSplit.transaction_journal_id).where(
            col(FireflySyncedSplit.firefly_transaction_id).in_(batch)
        )))
    return deleted


async def read_sync_journals(
    client: FireflyClient,
    session: Session,
    *,
    full: bool,
    start: str | None,
    cursor: datetime | None,
    mappings: Sequence[RefundAccountMapping],
) -> tuple[JournalRows, FireflyDeletions]:
    """Return journals to cache and confirmed journal/group deletions on a full sync."""
    incoming = index_journals(await client.get_all_transactions(tx_type="withdrawal", start=start))
    liability_ids = {m.liability_account_id for m in mappings}
    deleted = FireflyDeletions()
    if full:
        for account_id in sorted(liability_ids):
            groups = await client.get_all_complete_transactions_for_account(account_id)
            incoming.update(index_journals(groups, require_direction=True))

        receipt_groups = {
            gid
            for row in session.exec(select(Receipt.firefly_transaction_id, Receipt.firefly_voucher_transaction_id))
            for gid in row if gid is not None
        }
        music_order_groups = {
            gid
            for gid in session.exec(select(MusicOrder.firefly_transaction_id))
            if gid is not None
        }
        listed_groups = {gid for gid, _ in incoming.values()}
        deleted = await _refresh_missing_groups(
            client, session, incoming, session.exec(_cached_journals_to_refresh()), liability_ids,
            group_ids=(receipt_groups | music_order_groups) - listed_groups,
        )
    elif liability_ids and cursor is not None:
        # Firefly's calendar need not match the host. UTC-12 gives the earliest
        # possible local date; overlap one more day even across midnight or DST.
        earliest_day = cursor.astimezone(timezone(-timedelta(hours=12))).date()
        groups = await client.get_all_transactions_updated_after(earliest_day - timedelta(days=1))
        changes = index_journals(groups, require_direction=True)
        known = {r.transaction_journal_id for r in fetch_splits_by_journal_ids(session, list(changes))}
        for jid, row in changes.items():
            if jid in incoming or jid in known or _in_sync_scope(row[1], liability_ids):
                incoming[jid] = row
    return incoming, deleted


def _in_sync_scope(split: dict, liability_ids: set[int]) -> bool:
    return (
        split["type"] == "withdrawal"
        or parse_id(split["source_id"]) in liability_ids
        or parse_id(split["destination_id"]) in liability_ids
    )


async def backfill_refund_account_history(
    session: Session,
    mapping: RefundAccountMapping,
) -> int:
    """Fetch and atomically cache every complete transaction group for a refund account.

    Groups the reads confirm deleted are mirrored in the same commit, including whole
    receipts and cached journals outside the refund account.
    """
    transactions = await firefly_client.get_all_complete_transactions_for_account(
        mapping.liability_account_id
    )
    incoming = index_journals(transactions, require_direction=True)
    account_id = mapping.liability_account_id
    cached_ids = _cached_journals_to_refresh().where(
        (FireflySyncedSplit.firefly_source_account_id == account_id)
        | (FireflySyncedSplit.firefly_expense_account_id == account_id)
    )
    deleted = await _refresh_missing_groups(
        firefly_client, session, incoming, session.exec(cached_ids), {account_id},
    )
    now = datetime.now(timezone.utc)
    cache_journals(session, incoming, now)
    stored_paths = mirror_firefly_deletions(session, deleted)
    mapping.history_status = "completed"
    mapping.history_error = None
    mapping.updated_at = now
    session.add(mapping)
    session.commit()
    remove_unreferenced_attachment_files(session, stored_paths)
    return len(incoming)


def cache_journals(
    session: Session, incoming: JournalRows, now: datetime,
    receipt_products: dict[int, dict[str, int]] | None = None,
) -> date | None:
    """Stage remote fields only; callers commit the cache together with its coverage marker."""
    existing_by_jid = {r.transaction_journal_id: r for r in fetch_splits_by_journal_ids(session, list(incoming))}
    latest_withdrawal = None
    for journal_id, (transaction_id, raw_split) in incoming.items():
        description = str(raw_split.get("description") or "").strip()
        if not description:
            raise RuntimeError(
                f"Firefly transaction journal {journal_id} has no description"
            )
        raw_tags = raw_split.get("tags") or []
        if not isinstance(raw_tags, list):
            raise RuntimeError(
                f"Firefly transaction journal {journal_id} has invalid tags"
            )
        tags = [str(tag).strip() for tag in raw_tags if str(tag).strip()]
        tx_date = parse_transaction_date(raw_split.get("date"))
        tx_type = raw_split.get("type")
        if not isinstance(tx_type, str) or not tx_type:
            raise RuntimeError(f"Firefly transaction journal {journal_id} has no type")
        if tx_type == "withdrawal" and (latest_withdrawal is None or tx_date > latest_withdrawal):
            latest_withdrawal = tx_date
        values = {
            "firefly_transaction_id": transaction_id,
            "tx_type": tx_type,
            "tx_date": tx_date,
            "tx_time": parse_transaction_time(raw_split.get("date")),
            "amount_cents": parse_amount_cents(raw_split.get("amount")),
            "description": description,
            "normalized_description": description.lower(),
            "firefly_source_account_id": parse_id(raw_split.get("source_id")),
            "firefly_expense_account_id": parse_id(
                raw_split.get("destination_id")
            ),
            "firefly_expense_account_name": (
                str(raw_split.get("destination_name")).strip()
                if raw_split.get("destination_name")
                else None
            ),
            "firefly_category_name": (
                str(raw_split.get("category_name")).strip() or None
                if raw_split.get("category_name")
                else None
            ),
            "tags_json": json.dumps(tags),
            "synced_at": now,
        }
        existing = existing_by_jid.get(journal_id)
        product_id = (receipt_products or {}).get(transaction_id, {}).get(description.lower())
        if existing:
            for field, value in values.items():
                setattr(existing, field, value)
            if product_id and existing.linked_product_id is None:
                existing.linked_product_id = product_id
            session.add(existing)
        else:
            row = FireflySyncedSplit(
                transaction_journal_id=journal_id,
                **values,
                linked_product_id=product_id,
                is_ignored=False,
            )
            session.add(row)
    return latest_withdrawal


async def retry_refund_account_history(
    session: Session,
    mapping: RefundAccountMapping,
) -> RefundAccountMapping:
    try:
        await backfill_refund_account_history(session, mapping)
    except (httpx2.HTTPError, RuntimeError, SQLAlchemyError) as exc:
        session.rollback()
        mapping.history_status = "failed"
        mapping.history_error = str(exc)[:1000]
        mapping.updated_at = datetime.now(timezone.utc)
        session.add(mapping)
        session.commit()
    return mapping

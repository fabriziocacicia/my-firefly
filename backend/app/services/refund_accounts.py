import asyncio
import json
from collections.abc import Iterable, Sequence
from datetime import date, datetime, timedelta, timezone

import httpx
from sqlalchemy import ColumnElement, SQLColumnExpression, func
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup
from app.services.firefly import FireflyClient, firefly_client
from app.services.firefly_backlog import fetch_splits_by_journal_ids
from app.services.firefly_transaction_utils import (
    JournalRows,
    index_journals,
    parse_amount_cents,
    parse_id,
    parse_transaction_date,
    parse_transaction_time,
)

firefly_account_sync_lock = asyncio.Lock()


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


def product_refund_merge_groups(session: Session, product_id: int):
    """Compare every original member with its observed destination, including missing journals."""
    group_id = col(SplitMergeGroup.id)
    liability = col(RefundAccountMapping.liability_account_id)
    rows = session.exec(
        select(group_id, func.count(), func.count(liability), func.count(liability.distinct()))
        .select_from(SplitMergeGroup)
        .outerjoin(PriceRecord, col(PriceRecord.merged_into_group_id) == group_id)
        .outerjoin(FireflySyncedSplit,
                   (col(FireflySyncedSplit.transaction_journal_id) == col(PriceRecord.transaction_journal_id))
                   & (col(FireflySyncedSplit.merge_group_id) == group_id))
        .outerjoin(RefundAccountMapping, liability == col(FireflySyncedSplit.firefly_expense_account_id))
        .where(SplitMergeGroup.product_id == product_id, _in_refund_merge(group_id))
        .group_by(group_id).order_by(group_id)
    )
    return [
        {"merge_group_id": gid, "status": "returned" if total >= 2 and redirected == total and accounts == 1 else "needs_review"}
        for gid, total, redirected, accounts in rows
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


async def _refresh_missing_groups(
    client: FireflyClient, incoming: JournalRows, cached_ids: Iterable[tuple[int, int]], liability_ids: set[int]
) -> None:
    missing: dict[int, set[int]] = {}
    for jid, gid in cached_ids:
        if jid not in incoming:
            missing.setdefault(gid, set()).add(jid)
    for gid, jids in missing.items():
        group = await client.get_complete_transaction(gid, jids)
        for jid, row in index_journals([group], require_direction=True).items():
            if jid in incoming or jid in jids or _in_sync_scope(row[1], liability_ids):
                incoming[jid] = row


async def read_sync_journals(
    client: FireflyClient,
    session: Session,
    *,
    full: bool,
    start: str | None,
    cursor: datetime | None,
    mappings: Sequence[RefundAccountMapping],
) -> JournalRows:
    incoming = index_journals(await client.get_all_transactions(tx_type="withdrawal", start=start))
    liability_ids = {m.liability_account_id for m in mappings}
    if full:
        for account_id in sorted(liability_ids):
            groups = await client.get_all_complete_transactions_for_account(account_id)
            incoming.update(index_journals(groups, require_direction=True))

        cached_ids = select(FireflySyncedSplit.transaction_journal_id, FireflySyncedSplit.firefly_transaction_id)
        await _refresh_missing_groups(client, incoming, session.exec(cached_ids), liability_ids)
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
    return incoming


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
    """Fetch and atomically cache every complete transaction group for a refund account."""
    transactions = await firefly_client.get_all_complete_transactions_for_account(
        mapping.liability_account_id
    )
    incoming = index_journals(transactions, require_direction=True)
    account_id = mapping.liability_account_id
    cached_ids = select(
        FireflySyncedSplit.transaction_journal_id, FireflySyncedSplit.firefly_transaction_id
    ).where(
        (FireflySyncedSplit.firefly_source_account_id == account_id)
        | (FireflySyncedSplit.firefly_expense_account_id == account_id)
    )
    await _refresh_missing_groups(firefly_client, incoming, session.exec(cached_ids), {account_id})
    now = datetime.now(timezone.utc)
    cache_journals(session, incoming, now)
    mapping.history_status = "completed"
    mapping.history_error = None
    mapping.updated_at = now
    session.add(mapping)
    session.commit()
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
    except (httpx.HTTPError, RuntimeError, SQLAlchemyError) as exc:
        session.rollback()
        mapping.history_status = "failed"
        mapping.history_error = str(exc)[:1000]
        mapping.updated_at = datetime.now(timezone.utc)
        session.add(mapping)
        session.commit()
    return mapping

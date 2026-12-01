import json
import asyncio
from datetime import datetime, timezone

import httpx
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.services.firefly import firefly_client
from app.services.firefly_transaction_utils import (
    parse_amount_cents,
    parse_account_id,
    parse_transaction_date,
    parse_transaction_time,
)

firefly_account_sync_lock = asyncio.Lock()

async def backfill_refund_account_history(
    session: Session,
    mapping: RefundAccountMapping,
) -> int:
    """Fetch and atomically cache every complete transaction group for a refund account."""
    transactions = await firefly_client.get_all_complete_transactions_for_account(
        mapping.liability_account_id
    )
    incoming: dict[int, tuple[int, dict]] = {}
    for transaction in transactions:
        try:
            transaction_id = int(transaction.get("id"))
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Firefly returned a transaction group without a valid ID") from exc
        splits = (transaction.get("attributes") or {}).get("transactions")
        if not isinstance(splits, list):
            raise RuntimeError(
                f"Firefly transaction group {transaction_id} has no transaction rows"
            )
        for split in splits:
            try:
                journal_id = int(split.get("transaction_journal_id"))
            except (TypeError, ValueError) as exc:
                raise RuntimeError(
                    f"Firefly transaction group {transaction_id} has a row without a valid journal ID"
                ) from exc
            incoming[journal_id] = (transaction_id, split)

    prepared: dict[int, dict] = {}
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
        prepared[journal_id] = {
            "firefly_transaction_id": transaction_id,
            "tx_type": str(raw_split.get("type") or "withdrawal"),
            "tx_date": parse_transaction_date(raw_split.get("date")),
            "tx_time": parse_transaction_time(raw_split.get("date")),
            "amount_cents": parse_amount_cents(raw_split.get("amount")),
            "description": description,
            "normalized_description": description.lower(),
            "firefly_source_account_id": parse_account_id(raw_split.get("source_id")),
            "firefly_expense_account_id": parse_account_id(
                raw_split.get("destination_id")
            ),
            "firefly_expense_account_name": (
                str(raw_split.get("destination_name")).strip()
                if raw_split.get("destination_name")
                else None
            ),
            "firefly_category_name": (
                str(raw_split.get("category_name")).strip()
                if raw_split.get("category_name")
                else None
            ),
            "tags_json": json.dumps(tags),
        }

    existing_by_journal_id: dict[int, FireflySyncedSplit] = {}
    journal_ids = list(prepared)
    for start in range(0, len(journal_ids), 500):
        batch = journal_ids[start : start + 500]
        rows = session.exec(
            select(FireflySyncedSplit).where(
                FireflySyncedSplit.transaction_journal_id.in_(batch)
            )
        ).all()
        existing_by_journal_id.update(
            {row.transaction_journal_id: row for row in rows}
        )

    now = datetime.now(timezone.utc)
    for journal_id, values in prepared.items():
        values["synced_at"] = now
        existing = existing_by_journal_id.get(journal_id)
        if existing:
            for field, value in values.items():
                setattr(existing, field, value)
            session.add(existing)
        else:
            row = FireflySyncedSplit(
                transaction_journal_id=journal_id,
                **values,
                linked_product_id=None,
                is_ignored=False,
            )
            session.add(row)
            existing_by_journal_id[journal_id] = row

    mapping.history_status = "completed"
    mapping.history_error = None
    mapping.updated_at = now
    session.add(mapping)
    session.commit()
    return len(prepared)


async def retry_refund_account_history(
    session: Session,
    mapping: RefundAccountMapping,
) -> RefundAccountMapping:
    try:
        await backfill_refund_account_history(session, mapping)
    except (httpx.HTTPError, RuntimeError, SQLAlchemyError) as exc:
        if isinstance(exc, SQLAlchemyError):
            session.rollback()
            mapping = session.get(
                RefundAccountMapping, mapping.liability_account_id
            ) or mapping
        mapping.history_status = "failed"
        mapping.history_error = str(exc)[:1000]
        mapping.updated_at = datetime.now(timezone.utc)
        session.add(mapping)
        session.commit()
    return mapping

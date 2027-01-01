import asyncio
import json
import logging
from datetime import date, datetime, timedelta, timezone
from typing import List, Literal, Optional

import httpx2
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import case, func
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.core.database import get_session
from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_backlog_schemas import (
    OrphanPriceDeletion,
    PartialRefundAnswer,
    PartialReturnAnswer,
    RefundReviewPage,
    RefundReviewSelection,
)
from app.models.firefly_cache import FireflySyncJob, FireflySyncState, FireflySyncedSplit
from app.models.price import PriceRecord
from app.models.product import Product, format_firefly_description
from app.models.receipt import PartialRefundDecision, Receipt, ReceiptItem, ReceiptItemJournal
from app.services.firefly import firefly_client
from app.services.firefly_deletions import mirror_firefly_deletions, remove_unreferenced_attachment_files
from app.services.refund_accounts import (
    cache_journals,
    firefly_account_sync_lock,
    read_sync_journals,
)
from app.services.receipt_refunds import orphan_price_groups, receipt_refunds
from app.services.refund_eligibility import is_excluded_purchase_split, refund_review_cases
from app.services.firefly_backlog import (
    AttentionQueueResponse,
    BacklogIgnoreRequest,
    BacklogLinkRequest,
    BacklogResponse,
    BacklogSplitsResponse,
    BacklogUnlinkRequest,
    count_needs_attention,
    dissolve_merge_groups,
    excluded_journal_ids,
    fetch_prices_by_journal_ids,
    fetch_splits_by_journal_ids,
    is_music_store_split,
    query_attention_queue,
    query_backlog,
    query_backlog_group_splits,
    record_scoped_aliases_for_link,
)
from app.services.firefly_sync_jobs import (
    FireflySyncJobResponse,
    SSE_HEARTBEAT_SECONDS,
    broadcast_jobs_snapshot,
    dismiss_all_finished_sync_jobs,
    enqueue_firefly_rewrite_job,
    ensure_aware_utc,
    ensure_no_active_sync_job,
    jobs_snapshot_json,
    list_visible_sync_jobs,
    serialize_sync_job,
    subscribe_to_job_stream,
    unsubscribe_from_job_stream,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/firefly-sync", tags=["Firefly Backlog & Sync"])

INCREMENTAL_COOLDOWN_SECONDS = 60
INCREMENTAL_LOOKBACK_DAYS = 7

_sync_transactions_lock = firefly_account_sync_lock


class SyncStatusResponse(BaseModel):
    last_full_sync_at: Optional[datetime] = None
    last_incremental_sync_at: Optional[datetime] = None
    high_watermark_date: Optional[date] = None
    total_cached_splits: int = 0
    unassociated_count: int = 0
    linked_count: int = 0
    ignored_count: int = 0
    needs_attention_count: int = 0


class SyncTransactionsResponse(BaseModel):
    status: Literal["synced", "skipped_cooldown", "requires_full_sync"]
    mode: Literal["incremental", "full"]
    splits_upserted: int = 0
    last_full_sync_at: Optional[datetime] = None
    last_incremental_sync_at: Optional[datetime] = None
    high_watermark_date: Optional[date] = None


class DismissAllSyncJobsResponse(BaseModel):
    dismissed_count: int


@router.get("/status", response_model=SyncStatusResponse)
def get_sync_status(session: Session = Depends(get_session)):
    state = session.get(FireflySyncState, 1)
    refunds = receipt_refunds(session)
    purchase = ~is_excluded_purchase_split(refunds) & ~is_music_store_split()
    counts = session.exec(
        select(
            func.count(FireflySyncedSplit.id),
            func.coalesce(
                func.sum(
                    case(
                        (
                            purchase
                            & FireflySyncedSplit.linked_product_id.is_(None)
                            & FireflySyncedSplit.is_ignored.is_(False),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ),
            func.coalesce(
                func.sum(
                    case(
                        (
                            purchase
                            & FireflySyncedSplit.linked_product_id.is_not(None)
                            & FireflySyncedSplit.is_ignored.is_(False),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ),
            func.coalesce(
                func.sum(
                    case((purchase & FireflySyncedSplit.is_ignored.is_(True), 1), else_=0)
                ),
                0,
            ),
        )
    ).one()
    total_cached, unassociated, linked, ignored = (
        int(counts[0] or 0),
        int(counts[1] or 0),
        int(counts[2] or 0),
        int(counts[3] or 0),
    )
    return SyncStatusResponse(
        last_full_sync_at=state.last_full_sync_at if state else None,
        last_incremental_sync_at=state.last_incremental_sync_at if state else None,
        high_watermark_date=state.high_watermark_date if state else None,
        total_cached_splits=total_cached,
        unassociated_count=unassociated,
        linked_count=linked,
        ignored_count=ignored,
        needs_attention_count=count_needs_attention(session, refunds),
    )


@router.post("/transactions", response_model=SyncTransactionsResponse)
async def sync_firefly_transactions(
    mode: Literal["incremental", "full"] = Query("incremental"),
    session: Session = Depends(get_session),
):
    async with _sync_transactions_lock:
        state = session.get(FireflySyncState, 1)
        if state is None:
            state = FireflySyncState(id=1)
            session.add(state)
            session.commit()
            session.refresh(state)

        now = datetime.now(timezone.utc)
        mappings = session.exec(select(RefundAccountMapping)).all()
        cursor = ensure_aware_utc(state.modification_scan_started_at)

        if mode == "incremental":
            if state.last_full_sync_at is None or (mappings and cursor is None):
                return SyncTransactionsResponse(
                    status="requires_full_sync",
                    mode=mode,
                    last_full_sync_at=state.last_full_sync_at,
                    last_incremental_sync_at=state.last_incremental_sync_at,
                    high_watermark_date=state.high_watermark_date,
                )
            last_sync = ensure_aware_utc(
                state.last_incremental_sync_at or state.last_full_sync_at
            )
            if last_sync and (now - last_sync).total_seconds() < INCREMENTAL_COOLDOWN_SECONDS:
                return SyncTransactionsResponse(
                    status="skipped_cooldown",
                    mode=mode,
                    last_full_sync_at=state.last_full_sync_at,
                    last_incremental_sync_at=state.last_incremental_sync_at,
                    high_watermark_date=state.high_watermark_date,
                )

        start_param: Optional[str] = None
        if mode == "incremental" and state.high_watermark_date is not None:
            start_param = (
                state.high_watermark_date - timedelta(days=INCREMENTAL_LOOKBACK_DAYS)
            ).isoformat()

        try:
            incoming, deleted = await read_sync_journals(
                firefly_client, session, full=mode == "full", start=start_param, cursor=cursor, mappings=mappings
            )
        except (httpx2.HTTPError, RuntimeError) as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Unable to complete Firefly III transaction sync: {exc}",
            ) from exc

        pushed_receipts = session.exec(
            select(Receipt)
            .where(
                (Receipt.firefly_transaction_id.is_not(None))
                | (Receipt.firefly_voucher_transaction_id.is_not(None))
            )
            .options(
                selectinload(Receipt.items)
                .selectinload(ReceiptItem.product)
                .selectinload(Product.brand)
            )
        ).all()
        receipt_tx_product_map: dict[int, dict[str, int]] = {}
        for rec in pushed_receipts:
            name_map: dict[str, int] = {}
            for ri in rec.items:
                if ri.product and ri.product.name:
                    name_map[ri.product.name.strip().lower()] = ri.product_id
                    name_map[format_firefly_description(ri.product).lower()] = ri.product_id
            if rec.firefly_transaction_id:
                receipt_tx_product_map[rec.firefly_transaction_id] = name_map
            if rec.firefly_voucher_transaction_id:
                receipt_tx_product_map[rec.firefly_voucher_transaction_id] = name_map

        try:
            latest = cache_journals(session, incoming, now, receipt_tx_product_map)
        except RuntimeError as exc:
            session.rollback()
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        stored_paths = mirror_firefly_deletions(session, deleted)
        if latest and (not state.high_watermark_date or latest > state.high_watermark_date):
            state.high_watermark_date = latest
        if mode == "full":
            state.last_full_sync_at = now
            for mapping in mappings:
                mapping.history_status = "completed"
                mapping.history_error = None
                mapping.updated_at = now
        if mode == "full" or mappings:
            state.modification_scan_started_at = now
        state.last_incremental_sync_at = now
        session.add(state)
        session.commit()
        remove_unreferenced_attachment_files(session, stored_paths)

        return SyncTransactionsResponse(
            status="synced",
            mode=mode,
            splits_upserted=len(incoming),
            last_full_sync_at=state.last_full_sync_at,
            last_incremental_sync_at=state.last_incremental_sync_at,
            high_watermark_date=state.high_watermark_date,
        )


@router.get("/backlog", response_model=BacklogResponse)
def get_firefly_backlog(
    status: Literal["unassociated", "linked", "ignored"] = Query("unassociated"),
    category: Optional[str] = Query(
        None,
        description="Filter by Firefly category name, or '__uncategorized__' for null category",
    ),
    search: Optional[str] = Query(None),
    company_id: Optional[int] = Query(None),
    account_id: Optional[int] = Query(None),
    session: Session = Depends(get_session),
):
    return query_backlog(
        session,
        status=status,
        category=category,
        search=search,
        company_id=company_id,
        account_id=account_id,
    )


@router.get("/backlog/refund-reviews", response_model=RefundReviewPage)
def get_refund_reviews(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0),
                       session: Session = Depends(get_session)):
    cases = refund_review_cases(session, receipt_refunds(session))
    return RefundReviewPage(total=len(cases), items=cases[offset:offset + limit])


def _begin_write(session: Session) -> None:
    """Take SQLite's write lock, or answer 503 when another connection keeps holding it."""
    try:
        session.connection().exec_driver_sql("BEGIN IMMEDIATE")
    except OperationalError as exc:
        session.rollback()
        logger.warning("Review write found the database busy: %s", exc.orig)
        raise HTTPException(503, "The database is busy; retry the request") from exc


@router.put("/backlog/refund-reviews/{journal_id}", status_code=204)
async def select_refund_receipt_line(journal_id: int, selection: RefundReviewSelection,
                                     session: Session = Depends(get_session)):
    async with firefly_account_sync_lock:
        # Serialize the live candidate check and the choice, even across SQLite connections.
        _begin_write(session)
        split = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == journal_id)).first()
        if split is None:
            raise HTTPException(404, "Refund journal not found")
        refunds = receipt_refunds(session)
        line_id = selection.receipt_item_id
        if refunds.saved_choices.get(journal_id) != line_id:
            choices = refunds.choices.get(journal_id, {})
            if line_id not in choices:
                raise HTTPException(409, "This journal is not awaiting a choice of that receipt line")
            session.add(ReceiptItemJournal(transaction_journal_id=journal_id, receipt_item_id=line_id,
                                           firefly_transaction_id=split.firefly_transaction_id, expected_line_journals=choices[line_id]))
        session.commit()
        return Response(status_code=204)


@router.put("/backlog/refund-reviews/{journal_id}/partial-refund", status_code=204)
async def answer_partial_refund(journal_id: int, answer: PartialRefundAnswer,
                                session: Session = Depends(get_session)):
    async with firefly_account_sync_lock:
        _begin_write(session)
        split = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == journal_id)).first()
        if split is None:
            raise HTTPException(404, "Refund journal not found")
        refunds = receipt_refunds(session)
        if answer.receipt_item_id is not None:
            chosen_line = (answer.receipt_item_id, answer.basis)
            if refunds.line_partial_answers.get(journal_id) != chosen_line:
                if answer.receipt_item_id not in refunds.line_partial_choices.get(journal_id, set()):
                    raise HTTPException(409, "This journal is not awaiting that receipt partial refund answer")
                session.merge(PartialRefundDecision(
                    transaction_journal_id=journal_id, firefly_transaction_id=split.firefly_transaction_id,
                    kind="refund", receipt_item_id=answer.receipt_item_id, basis=answer.basis,
                ))
            session.commit()
            return Response(status_code=204)
        chosen = ("none", None, None) if answer.none_of_these else ("refund", answer.purchase_journal_id, answer.basis)
        if refunds.partial_answers.get(journal_id) != chosen:
            purchases = refunds.partial_choices.get(journal_id)
            if purchases is None or (chosen[1] is not None and chosen[1] not in purchases):
                raise HTTPException(409, "This journal is not awaiting that partial refund answer")
            kind, purchase, basis = chosen
            session.merge(PartialRefundDecision(transaction_journal_id=journal_id, firefly_transaction_id=split.firefly_transaction_id,
                                                kind=kind, purchase_journal_id=purchase, basis=basis))
        session.commit()
        return Response(status_code=204)


@router.put("/backlog/refund-reviews/lines/{receipt_item_id}/partial-return", status_code=204)
async def confirm_partial_return(receipt_item_id: int, answer: PartialReturnAnswer,
                                 session: Session = Depends(get_session)):
    async with firefly_account_sync_lock:
        _begin_write(session)
        if session.get(ReceiptItem, receipt_item_id) is None:
            raise HTTPException(404, "Receipt line not found")
        splits = fetch_splits_by_journal_ids(session, answer.journal_ids)
        if len(splits) != len(answer.journal_ids):
            raise HTTPException(404, "Return journal not found")
        refunds = receipt_refunds(session)
        if refunds.unit_returns.get(receipt_item_id) != set(answer.journal_ids):
            raise HTTPException(409, "This line is not awaiting that set of returned units")
        for split in splits:
            if split.transaction_journal_id not in refunds.confirmed_return_journals:
                session.merge(PartialRefundDecision(
                    transaction_journal_id=split.transaction_journal_id, firefly_transaction_id=split.firefly_transaction_id,
                    kind="return", receipt_item_id=receipt_item_id,
                ))
        session.commit()
        return Response(status_code=204)


@router.post("/backlog/orphan-prices/delete", status_code=204)
async def delete_orphan_prices(selection: OrphanPriceDeletion, session: Session = Depends(get_session)):
    async with firefly_account_sync_lock:
        # The surplus shown may have shrunk since; re-check it inside the write transaction.
        _begin_write(session)
        ids = set(selection.price_record_ids)
        prices = session.exec(select(PriceRecord).where(col(PriceRecord.id).in_(ids))).all()
        if len(prices) != len(ids):
            raise HTTPException(404, "Price not found")
        group = next((g for g in orphan_price_groups(session) if ids <= {p.id for p in g.prices}), None)
        if group is None or len(ids) > len(group.prices) - len(group.lines):
            raise HTTPException(409, "These prices are no longer surplus legacy prices of one store, day and product")
        for price in prices:
            session.delete(price)
        session.commit()
        return Response(status_code=204)


@router.get("/backlog/attention", response_model=AttentionQueueResponse)
async def get_backlog_attention_queue(
    company_id: Optional[int] = Query(None),
    account_id: Optional[int] = Query(None),
    category: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    verification_status: Optional[Literal["missing", "needs_review"]] = Query(None),
    session: Session = Depends(get_session),
):
    return await query_attention_queue(
        session,
        company_id=company_id,
        account_id=account_id,
        category=category,
        search=search,
        verification_status=verification_status,
    )


@router.get("/backlog/splits", response_model=BacklogSplitsResponse)
def get_backlog_group_splits(
    normalized_description: str = Query(...),
    category_name: Optional[str] = Query(None),
    status: Literal["unassociated", "linked", "ignored"] = Query("unassociated"),
    linked_product_id: Optional[int] = Query(None),
    company_id: Optional[int] = Query(None),
    account_id: Optional[int] = Query(None),
    session: Session = Depends(get_session),
):
    return query_backlog_group_splits(
        session,
        normalized_description=normalized_description,
        category_name=category_name,
        status=status,
        linked_product_id=linked_product_id,
        company_id=company_id,
        account_id=account_id,
    )


def _reject_excluded_journals(session: Session, journal_ids: List[int], action: str) -> None:
    """409 for returns, reimbursements and merges touched by a return: their state must survive unmapping."""
    excluded = excluded_journal_ids(session, journal_ids)
    if excluded:
        raise HTTPException(
            status_code=409,
            detail=f"Returned or refund settlement splits cannot be {action}: journals "
            + ", ".join(map(str, excluded)),
        )


@router.post("/backlog/ignore")
def ignore_backlog_splits(
    req: BacklogIgnoreRequest,
    session: Session = Depends(get_session),
):
    _reject_excluded_journals(
        session, req.transaction_journal_ids, "ignored" if req.ignored else "restored"
    )
    splits = fetch_splits_by_journal_ids(session, req.transaction_journal_ids)
    if req.ignored:
        group_ids = {s.merge_group_id for s in splits if s.merge_group_id is not None}
        if group_ids:
            dissolve_merge_groups(session, group_ids)
    for s in splits:
        s.is_ignored = req.ignored
        if req.ignored:
            s.linked_product_id = None
        session.add(s)
    session.commit()
    return {"updated_count": len(splits), "ignored": req.ignored}


@router.post("/backlog/unlink")
def unlink_backlog_splits(
    req: BacklogUnlinkRequest,
    session: Session = Depends(get_session),
):
    """Unlinks cached Firefly splits back to the unassociated backlog locally without touching Firefly III."""
    _reject_excluded_journals(session, req.transaction_journal_ids, "unlinked")
    splits = fetch_splits_by_journal_ids(session, req.transaction_journal_ids)
    group_ids = {s.merge_group_id for s in splits if s.merge_group_id is not None}
    if group_ids:
        dissolve_merge_groups(session, group_ids)
    for s in splits:
        s.linked_product_id = None
        s.is_ignored = False
        session.add(s)

    synced_prices = fetch_prices_by_journal_ids(
        session, req.transaction_journal_ids, source_type="firefly_sync"
    )
    for pr in synced_prices:
        session.delete(pr)

    session.commit()
    return {"updated_count": len(splits)}


@router.post("/backlog/link", status_code=202, response_model=FireflySyncJobResponse)
async def link_backlog_splits_to_product(
    req: BacklogLinkRequest,
    session: Session = Depends(get_session),
):
    product = session.exec(
        select(Product)
        .where(Product.id == req.product_id)
        .options(selectinload(Product.brand), selectinload(Product.tags))
    ).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    assert product.id is not None
    ensure_no_active_sync_job(session, product.id)

    splits = fetch_splits_by_journal_ids(session, req.transaction_journal_ids)
    if not splits:
        raise HTTPException(
            status_code=404, detail="No matching cached Firefly splits found"
        )
    _reject_excluded_journals(session, req.transaction_journal_ids, "linked")

    record_scoped_aliases_for_link(
        session,
        product_id=product.id,
        splits=splits,
        alias_scope=req.alias_scope,
    )

    job = enqueue_firefly_rewrite_job(
        session, product, splits, job_type="backlog_link"
    )
    return serialize_sync_job(job)


@router.get("/jobs", response_model=List[FireflySyncJobResponse])
def list_sync_jobs(
    include_dismissed: bool = Query(False),
    limit: int = Query(20, ge=1, le=100),
    session: Session = Depends(get_session),
):
    return list_visible_sync_jobs(session, include_dismissed=include_dismissed, limit=limit)


@router.get("/jobs/stream")
async def stream_sync_jobs(
    request: Request,
    session: Session = Depends(get_session),
):
    """
    Server-Sent Events stream emitting `snapshot` immediately and `jobs` updates
    whenever background Firefly rewrite jobs progress or finish.
    Closes once no queued/running jobs remain.
    """
    loop = asyncio.get_running_loop()
    subscriber, queue = subscribe_to_job_stream(loop)
    bind = session.get_bind()
    initial_jobs = list_visible_sync_jobs(session, include_dismissed=False, limit=20)
    initial_json = json.dumps([j.model_dump(mode="json") for j in initial_jobs])
    has_active_initially = any(j.status in {"queued", "running"} for j in initial_jobs)

    async def event_generator():
        try:
            yield f"event: snapshot\ndata: {initial_json}\n\n"
            if not has_active_initially:
                return
            while True:
                if await request.is_disconnected():
                    break
                try:
                    payload_json = await asyncio.wait_for(
                        queue.get(), timeout=SSE_HEARTBEAT_SECONDS
                    )
                except asyncio.TimeoutError:
                    with Session(bind) as db_session:
                        refreshed_json = jobs_snapshot_json(db_session)
                        parsed = json.loads(refreshed_json)
                        if not any(
                            j.get("status") in {"queued", "running"}
                            for j in parsed
                            if isinstance(j, dict)
                        ):
                            yield f"event: jobs\ndata: {refreshed_json}\n\n"
                            break
                    yield ": keepalive\n\n"
                    continue
                yield f"event: jobs\ndata: {payload_json}\n\n"
                try:
                    parsed = json.loads(payload_json)
                    if not any(
                        j.get("status") in {"queued", "running"}
                        for j in parsed
                        if isinstance(j, dict)
                    ):
                        break
                except Exception:
                    pass
        finally:
            unsubscribe_from_job_stream(subscriber)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/jobs/dismiss-all", response_model=DismissAllSyncJobsResponse)
def dismiss_all_sync_jobs(session: Session = Depends(get_session)):
    dismissed_count = dismiss_all_finished_sync_jobs(session)
    return DismissAllSyncJobsResponse(dismissed_count=dismissed_count)


@router.get("/jobs/{job_id}", response_model=FireflySyncJobResponse)
def get_sync_job(job_id: int, session: Session = Depends(get_session)):
    job = session.get(FireflySyncJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Sync job not found")
    return serialize_sync_job(job)


@router.post("/jobs/{job_id}/dismiss", response_model=FireflySyncJobResponse)
def dismiss_sync_job(job_id: int, session: Session = Depends(get_session)):
    job = session.get(FireflySyncJob, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Sync job not found")
    if job.status in {"queued", "running"}:
        raise HTTPException(
            status_code=409, detail="Cannot dismiss an active sync job"
        )
    job.dismissed_at = datetime.now(timezone.utc)
    session.add(job)
    session.commit()
    session.refresh(job)
    broadcast_jobs_snapshot(session)
    return serialize_sync_job(job)

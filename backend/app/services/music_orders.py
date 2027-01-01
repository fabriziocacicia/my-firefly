from datetime import date, datetime, time as dt_time, timezone
import logging
from typing import Any, Optional
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
import httpx2
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.models.account_metadata import AccountMetadata, AccountRole
from app.models.music_order import (
    MusicOrder,
    MusicOrderCreateRequest,
    MusicOrderParseResponse,
    MusicOrderRead,
    MusicOrderSyncResponse,
    MusicOrderTrack,
    MusicOrderTrackInput,
    MusicOrderTrackRead,
    MusicOrderUpdateRequest,
    MusicStoreInfo,
)
from app.services.firefly import firefly_client
from app.services.firefly_backlog import chunked
from app.services.firefly_transaction_utils import (
    parse_amount_cents,
    parse_id,
    parse_transaction_date,
    parse_transaction_time,
)
from app.services.music_parsers import MusicReceiptParseError, parse_music_receipt
from app.services.refund_accounts import firefly_account_sync_lock

logger = logging.getLogger(__name__)

ROME_TZ = ZoneInfo("Europe/Rome")
BULK_IMPORT_PROVIDERS = frozenset({"beatport", "traxsource"})

MUSIC_STORE_IMPORT_HINTS: dict[str, str] = {
    "beatport": (
        "Paste the Beatport email receipt or upload .eml/.rtf/.txt. "
        "Includes track titles, formats, VAT, and exact EUR total."
    ),
    "traxsource": (
        "Paste the Traxsource confirmation email or export it as .rtf/.txt/.eml "
        "(keep the email header to auto-fill time). Discounts, VAT, and EUR total are split proportionally."
    ),
    "qobuz": (
        "Track-by-track manual entry. Use the form below to add tracks and split or set each track's EUR price."
    ),
    "bandcamp": (
        "Track-by-track manual entry. Use the form below to add tracks and split or set each track's EUR price."
    ),
}


def _require_music_store_meta(session: Session, store_account_id: int) -> AccountMetadata:
    meta = session.get(AccountMetadata, store_account_id)
    if not meta or meta.role != AccountRole.MUSIC_STORE or not meta.music_store_provider:
        raise HTTPException(
            status_code=400,
            detail=f"Account #{store_account_id} is not configured as a Music Store.",
        )
    return meta


def _format_firefly_datetime(purchase_date: date, purchase_time: Optional[str]) -> str:
    parsed_time = (
        dt_time.fromisoformat(purchase_time)
        if purchase_time
        else dt_time(12, 0)
    )
    local_dt = datetime.combine(purchase_date, parsed_time, tzinfo=ROME_TZ)
    return local_dt.isoformat()


def _format_split_description(track_name: str, item_kind: str) -> str:
    prefix = "Acquisto Album" if item_kind == "album" else "Acquisto Traccia"
    return f"{prefix}: {track_name}"


def _resolve_group_title(
    explicit_title: Optional[str], track_count: int
) -> Optional[str]:
    if explicit_title is not None:
        clean = explicit_title.strip()
        return clean or None
    return "Acquisto tracce" if track_count >= 2 else None


async def list_music_stores(session: Session) -> list[MusicStoreInfo]:
    metas = session.exec(
        select(AccountMetadata).where(
            AccountMetadata.role == AccountRole.MUSIC_STORE,
            AccountMetadata.music_store_provider.is_not(None),
        )
    ).all()
    if not metas:
        return []

    account_ids = {m.firefly_account_id for m in metas}
    names = await firefly_client.resolve_expense_account_names(account_ids)

    stores = [
        MusicStoreInfo(
            id=meta.firefly_account_id,
            name=names.get(meta.firefly_account_id, f"Account #{meta.firefly_account_id}"),
            provider=meta.music_store_provider,
            supports_bulk_import=meta.music_store_provider in BULK_IMPORT_PROVIDERS,
            import_hint=MUSIC_STORE_IMPORT_HINTS.get(
                meta.music_store_provider,
                "Manual track-by-track entry.",
            ),
        )
        for meta in metas
        if meta.music_store_provider
    ]
    stores.sort(key=lambda s: s.name.lower())
    return stores


def find_duplicate_warning(
    session: Session,
    *,
    store_account_id: int,
    store_provider: str,
    purchase_date: date,
    total_cents: int,
    external_order_id: Optional[str],
) -> Optional[str]:
    if external_order_id:
        existing_ext = session.exec(
            select(MusicOrder).where(
                MusicOrder.store_provider == store_provider,
                MusicOrder.external_order_id == external_order_id,
            )
        ).first()
        if existing_ext:
            return (
                f"Order #{external_order_id} ({store_provider}) was already imported on "
                f"{existing_ext.purchase_date.isoformat()} (Firefly #{existing_ext.firefly_transaction_id})."
            )

    existing_trip = session.exec(
        select(MusicOrder).where(
            MusicOrder.store_account_id == store_account_id,
            MusicOrder.purchase_date == purchase_date,
            MusicOrder.total_cents == total_cents,
        )
    ).first()
    if existing_trip:
        return (
            f"An order for €{total_cents / 100:.2f} on {purchase_date.isoformat()} "
            f"already exists (Firefly #{existing_trip.firefly_transaction_id})."
        )
    return None


async def parse_store_receipt(
    session: Session,
    *,
    store_account_id: int,
    raw_text: Optional[str] = None,
    file_bytes: Optional[bytes] = None,
    filename: Optional[str] = None,
) -> MusicOrderParseResponse:
    meta = _require_music_store_meta(session, store_account_id)
    provider = meta.music_store_provider or ""
    if provider not in BULK_IMPORT_PROVIDERS:
        raise HTTPException(
            status_code=400,
            detail=f"Bulk receipt import is not enabled for '{provider}'. Use track-by-track entry.",
        )

    try:
        parsed = await run_in_threadpool(
            parse_music_receipt,
            provider,
            raw_text=raw_text,
            file_bytes=file_bytes,
            filename=filename,
        )
    except MusicReceiptParseError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    duplicate_warning = find_duplicate_warning(
        session,
        store_account_id=store_account_id,
        store_provider=provider,
        purchase_date=parsed.purchase_date,
        total_cents=parsed.total_cents,
        external_order_id=parsed.external_order_id,
    )

    return MusicOrderParseResponse(
        store_account_id=store_account_id,
        provider=provider,
        purchase_date=parsed.purchase_date,
        purchase_time=parsed.purchase_time,
        external_order_id=parsed.external_order_id,
        group_title=_resolve_group_title(None, len(parsed.tracks)),
        total_cents=parsed.total_cents,
        tracks=[
            MusicOrderTrackRead(
                position=t.position,
                track_name=t.track_name,
                artist=t.artist,
                title=t.title,
                audio_format=t.audio_format,
                item_kind=t.item_kind,
                amount_cents=t.amount_cents,
            )
            for t in parsed.tracks
        ],
        warnings=parsed.warnings,
        duplicate_warning=duplicate_warning,
    )


def build_firefly_music_payload(
    *,
    store_account_id: int,
    source_account_id: int,
    purchase_date: date,
    purchase_time: Optional[str],
    group_title: Optional[str],
    notes: Optional[str],
    tracks: list[MusicOrderTrackInput],
) -> dict[str, Any]:
    tx_datetime = _format_firefly_datetime(purchase_date, purchase_time)
    resolved_title = _resolve_group_title(group_title, len(tracks))

    splits: list[dict[str, Any]] = []
    for track in tracks:
        split: dict[str, Any] = {
            "type": "withdrawal",
            "date": tx_datetime,
            "amount": f"{track.amount_cents / 100:.2f}",
            "description": _format_split_description(track.track_name, track.item_kind),
            "source_id": str(source_account_id),
            "destination_id": str(store_account_id),
            "category_name": "Music",
            "tags": ["DJ", "Track"],
        }
        if notes:
            split["notes"] = notes
        splits.append(split)

    payload: dict[str, Any] = {
        "apply_rules": True,
        "error_if_duplicate_hash": False,
        "transactions": splits,
    }
    if resolved_title:
        payload["group_title"] = resolved_title
    return payload


def _to_order_read(
    order: MusicOrder,
    store_names: dict[int, str],
) -> MusicOrderRead:
    sorted_tracks = sorted(order.tracks, key=lambda t: (t.position, t.id or 0))
    return MusicOrderRead(
        id=order.id or 0,
        firefly_transaction_id=order.firefly_transaction_id,
        store_account_id=order.store_account_id,
        store_name=store_names.get(
            order.store_account_id, f"Account #{order.store_account_id}"
        ),
        store_provider=order.store_provider,
        source_account_id=order.source_account_id,
        source_account_name=order.source_account_name,
        purchase_date=order.purchase_date,
        purchase_time=order.purchase_time,
        group_title=order.group_title,
        total_cents=order.total_cents,
        external_order_id=order.external_order_id,
        origin=order.origin,
        is_excluded=order.is_excluded,
        notes=order.notes,
        created_at=order.created_at,
        updated_at=order.updated_at,
        tracks=[
            MusicOrderTrackRead(
                id=t.id,
                transaction_journal_id=t.transaction_journal_id,
                position=t.position,
                track_name=t.track_name,
                artist=t.artist,
                title=t.title,
                audio_format=t.audio_format,
                item_kind=t.item_kind,
                amount_cents=t.amount_cents,
            )
            for t in sorted_tracks
        ],
    )


async def create_music_order(
    session: Session, payload: MusicOrderCreateRequest
) -> MusicOrderRead:
    meta = _require_music_store_meta(session, payload.store_account_id)
    provider = meta.music_store_provider or ""
    total_cents = sum(t.amount_cents for t in payload.tracks)

    firefly_payload = build_firefly_music_payload(
        store_account_id=payload.store_account_id,
        source_account_id=payload.source_account_id,
        purchase_date=payload.purchase_date,
        purchase_time=payload.purchase_time,
        group_title=payload.group_title,
        notes=payload.notes,
        tracks=payload.tracks,
    )
    resolved_title = firefly_payload.get("group_title")

    try:
        response = await firefly_client.create_transaction(firefly_payload)
    except (httpx2.HTTPError, RuntimeError) as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to post music order to Firefly III: {exc}",
        ) from exc

    tx_data = response.get("data", {}) if isinstance(response, dict) else {}
    firefly_tx_id = parse_id(tx_data.get("id"))
    if not firefly_tx_id:
        raise HTTPException(
            status_code=502,
            detail="Firefly III did not return a valid transaction ID.",
        )

    attrs = tx_data.get("attributes", {}) if isinstance(tx_data, dict) else {}
    tx_splits = attrs.get("transactions", []) if isinstance(attrs, dict) else []
    source_name = (
        tx_splits[0].get("source_name")
        if tx_splits and isinstance(tx_splits[0], dict)
        else None
    )

    now = datetime.now(timezone.utc)
    order = MusicOrder(
        firefly_transaction_id=firefly_tx_id,
        store_account_id=payload.store_account_id,
        store_provider=provider,
        source_account_id=payload.source_account_id,
        source_account_name=source_name,
        purchase_date=payload.purchase_date,
        purchase_time=payload.purchase_time,
        group_title=resolved_title,
        total_cents=total_cents,
        external_order_id=payload.external_order_id,
        origin="companion",
        is_excluded=False,
        notes=payload.notes,
        created_at=now,
        updated_at=now,
    )
    session.add(order)
    session.flush()

    for idx, track_input in enumerate(payload.tracks):
        raw_split = tx_splits[idx] if idx < len(tx_splits) and isinstance(tx_splits[idx], dict) else {}
        journal_id = parse_id(raw_split.get("transaction_journal_id"))
        session.add(
            MusicOrderTrack(
                music_order_id=order.id,
                transaction_journal_id=journal_id,
                position=idx,
                track_name=track_input.track_name,
                artist=track_input.artist,
                title=track_input.title,
                audio_format=track_input.audio_format,
                item_kind=track_input.item_kind,
                amount_cents=track_input.amount_cents,
            )
        )

    session.commit()
    persisted = session.exec(
        select(MusicOrder)
        .where(MusicOrder.id == order.id)
        .options(selectinload(MusicOrder.tracks))
    ).one()
    names = await firefly_client.resolve_expense_account_names({persisted.store_account_id})
    return _to_order_read(persisted, names)


async def list_music_orders(
    session: Session,
    *,
    store_account_id: Optional[int] = None,
    provider: Optional[str] = None,
    include_excluded: bool = True,
) -> list[MusicOrderRead]:
    stmt = (
        select(MusicOrder)
        .options(selectinload(MusicOrder.tracks))
        .order_by(MusicOrder.purchase_date.desc(), MusicOrder.id.desc())
    )
    if store_account_id is not None:
        stmt = stmt.where(MusicOrder.store_account_id == store_account_id)
    if provider:
        stmt = stmt.where(MusicOrder.store_provider == provider.strip().lower())
    if not include_excluded:
        stmt = stmt.where(MusicOrder.is_excluded.is_(False))

    orders = session.exec(stmt).all()
    if not orders:
        return []
    account_ids = {o.store_account_id for o in orders}
    names = await firefly_client.resolve_expense_account_names(account_ids)
    return [_to_order_read(o, names) for o in orders]


async def update_music_order(
    session: Session, order_id: int, payload: MusicOrderUpdateRequest
) -> MusicOrderRead:
    order = session.exec(
        select(MusicOrder)
        .where(MusicOrder.id == order_id)
        .options(selectinload(MusicOrder.tracks))
    ).first()
    if not order:
        raise HTTPException(status_code=404, detail=f"Music order #{order_id} not found")

    if payload.is_excluded is not None:
        order.is_excluded = payload.is_excluded
    if "notes" in payload.model_fields_set:
        if payload.notes is None:
            order.notes = None
        else:
            clean_notes = payload.notes.strip()
            order.notes = clean_notes or None
    order.updated_at = datetime.now(timezone.utc)
    session.add(order)
    session.commit()
    session.refresh(order)

    names = await firefly_client.resolve_expense_account_names({order.store_account_id})
    return _to_order_read(order, names)


def _extract_track_name_and_kind(raw_description: str) -> tuple[str, str]:
    clean = raw_description.strip()
    lower = clean.lower()
    if lower.startswith("acquisto album:"):
        return clean[len("acquisto album:") :].strip() or clean, "album"
    if lower.startswith("acquisto traccia:"):
        return clean[len("acquisto traccia:") :].strip() or clean, "track"
    return clean, "track"


def _split_has_dj_track_tags(split: dict[str, Any]) -> bool:
    tags = {str(tag).strip().lower() for tag in (split.get("tags") or []) if tag}
    return "dj" in tags and "track" in tags


async def sync_historical_music_orders(session: Session) -> MusicOrderSyncResponse:
    """Import existing DJ+Track orders from configured music_store accounts without touching Firefly."""
    async with firefly_account_sync_lock:
        return await _sync_historical_music_orders_locked(session)


async def _sync_historical_music_orders_locked(session: Session) -> MusicOrderSyncResponse:
    metas = session.exec(
        select(AccountMetadata).where(
            AccountMetadata.role == AccountRole.MUSIC_STORE,
            AccountMetadata.music_store_provider.is_not(None),
        )
    ).all()
    if not metas:
        return MusicOrderSyncResponse(
            stores_scanned=0,
            created=0,
            updated=0,
            unchanged=0,
            skipped_non_track=0,
        )

    created = 0
    updated = 0
    unchanged = 0
    skipped_non_track = 0

    for meta in metas:
        store_account_id = meta.firefly_account_id
        store_provider = meta.music_store_provider or ""
        try:
            raw_groups = await firefly_client.get_all_transactions_for_account(
                store_account_id
            )
        except (httpx2.HTTPError, RuntimeError) as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Failed to fetch Firefly history for store #{store_account_id}: {exc}",
            ) from exc

        grouped: dict[int, tuple[Optional[str], dict[int, dict[str, Any]]]] = {}
        for group in raw_groups:
            tx_id = parse_id(group.get("id")) if isinstance(group, dict) else None
            attrs = group.get("attributes") if isinstance(group, dict) else None
            splits = attrs.get("transactions") if isinstance(attrs, dict) else None
            if not tx_id or not isinstance(splits, list):
                continue
            raw_title = attrs.get("group_title") if isinstance(attrs, dict) else None
            clean_title = raw_title.strip() if isinstance(raw_title, str) and raw_title.strip() else None
            prev_title, journal_map = grouped.get(tx_id, (None, {}))
            if prev_title is None and clean_title is not None:
                prev_title = clean_title
            for split in splits:
                if not isinstance(split, dict):
                    continue
                jid = parse_id(split.get("transaction_journal_id"))
                if jid and jid not in journal_map:
                    journal_map[jid] = split
            grouped[tx_id] = (prev_title, journal_map)

        existing_by_tx_id: dict[int, MusicOrder] = {}
        for batch in chunked(sorted(grouped.keys())):
            for existing_order in session.exec(
                select(MusicOrder)
                .where(col(MusicOrder.firefly_transaction_id).in_(batch))
                .options(selectinload(MusicOrder.tracks))
            ):
                existing_by_tx_id[existing_order.firefly_transaction_id] = existing_order

        for tx_id, (group_title, journal_map) in grouped.items():
            withdrawal_splits = [
                sp
                for sp in journal_map.values()
                if str(sp.get("type", "")).lower() == "withdrawal"
                and parse_id(sp.get("destination_id")) == store_account_id
            ]
            if not withdrawal_splits:
                continue

            if not any(_split_has_dj_track_tags(sp) for sp in withdrawal_splits):
                skipped_non_track += 1
                continue

            first_split = withdrawal_splits[0]
            try:
                purchase_date = parse_transaction_date(first_split.get("date"))
            except RuntimeError:
                logger.warning("Skipping Firefly music order #%s: invalid date %r", tx_id, first_split.get("date"))
                continue
            raw_time = parse_transaction_time(first_split.get("date"))
            purchase_time = raw_time[:5] if raw_time else None
            source_account_id = parse_id(first_split.get("source_id"))
            raw_source_name = first_split.get("source_name")
            source_account_name = (
                raw_source_name.strip()
                if isinstance(raw_source_name, str) and raw_source_name.strip()
                else None
            )

            track_rows: list[tuple[Optional[int], int, str, str, int]] = []
            try:
                for idx, sp in enumerate(withdrawal_splits):
                    jid = parse_id(sp.get("transaction_journal_id"))
                    track_name, item_kind = _extract_track_name_and_kind(
                        str(sp.get("description") or "")
                    )
                    amount_cents = parse_amount_cents(sp.get("amount"))
                    track_rows.append((jid, idx, track_name, item_kind, amount_cents))
            except RuntimeError as exc:
                logger.warning("Skipping Firefly music order #%s: %s", tx_id, exc)
                continue

            total_cents = sum(row[4] for row in track_rows)
            existing = existing_by_tx_id.get(tx_id)

            if existing:
                if existing.origin != "firefly_import":
                    unchanged += 1
                    continue
                existing_tracks = sorted(
                    existing.tracks, key=lambda t: (t.position, t.id or 0)
                )
                existing_sig = [
                    (t.transaction_journal_id, t.position, t.track_name, t.item_kind, t.amount_cents)
                    for t in existing_tracks
                ]
                same_header = (
                    existing.store_account_id == store_account_id
                    and existing.store_provider == store_provider
                    and existing.source_account_id == source_account_id
                    and existing.source_account_name == source_account_name
                    and existing.purchase_date == purchase_date
                    and existing.purchase_time == purchase_time
                    and existing.group_title == group_title
                    and existing.total_cents == total_cents
                )
                if same_header and existing_sig == track_rows:
                    unchanged += 1
                    continue

                existing.store_account_id = store_account_id
                existing.store_provider = store_provider
                existing.source_account_id = source_account_id
                existing.source_account_name = source_account_name
                existing.purchase_date = purchase_date
                existing.purchase_time = purchase_time
                existing.group_title = group_title
                existing.total_cents = total_cents
                existing.updated_at = datetime.now(timezone.utc)
                session.add(existing)
                for old_track in existing_tracks:
                    session.delete(old_track)
                session.flush()
                session.expire(existing, ["tracks"])
                for jid, pos, track_name, item_kind, amount_cents in track_rows:
                    session.add(
                        MusicOrderTrack(
                            music_order_id=existing.id,
                            transaction_journal_id=jid,
                            position=pos,
                            track_name=track_name,
                            item_kind=item_kind,
                            amount_cents=amount_cents,
                        )
                    )
                updated += 1
                continue

            now = datetime.now(timezone.utc)
            new_order = MusicOrder(
                firefly_transaction_id=tx_id,
                store_account_id=store_account_id,
                store_provider=store_provider,
                source_account_id=source_account_id,
                source_account_name=source_account_name,
                purchase_date=purchase_date,
                purchase_time=purchase_time,
                group_title=group_title,
                total_cents=total_cents,
                origin="firefly_import",
                is_excluded=False,
                created_at=now,
                updated_at=now,
            )
            session.add(new_order)
            session.flush()
            for jid, pos, track_name, item_kind, amount_cents in track_rows:
                session.add(
                    MusicOrderTrack(
                        music_order_id=new_order.id,
                        transaction_journal_id=jid,
                        position=pos,
                        track_name=track_name,
                        item_kind=item_kind,
                        amount_cents=amount_cents,
                    )
                )
            created += 1

    session.commit()
    return MusicOrderSyncResponse(
        stores_scanned=len(metas),
        created=created,
        updated=updated,
        unchanged=unchanged,
        skipped_non_track=skipped_non_track,
    )

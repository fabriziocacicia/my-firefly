from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from sqlmodel import Session

from app.core.database import get_session
from app.models.music_order import (
    MusicOrderCreateRequest,
    MusicOrderParseResponse,
    MusicOrderRead,
    MusicOrderSyncResponse,
    MusicOrderUpdateRequest,
    MusicStoreInfo,
)
from app.services import music_orders as music_orders_service

router = APIRouter(prefix="/music-orders", tags=["Music Orders"])


@router.get("/stores", response_model=List[MusicStoreInfo])
async def get_music_stores(session: Session = Depends(get_session)):
    return await music_orders_service.list_music_stores(session)


@router.post("/parse", response_model=MusicOrderParseResponse)
async def parse_music_order_receipt(
    store_account_id: int = Form(...),
    raw_text: Optional[str] = Form(default=None),
    file: Optional[UploadFile] = File(default=None),
    session: Session = Depends(get_session),
):
    file_bytes: Optional[bytes] = None
    filename: Optional[str] = None
    if file is not None:
        read_bytes = await file.read()
        if read_bytes:
            file_bytes = read_bytes
            filename = file.filename

    return music_orders_service.parse_store_receipt(
        session,
        store_account_id=store_account_id,
        raw_text=raw_text if raw_text and raw_text.strip() else None,
        file_bytes=file_bytes,
        filename=filename,
    )


@router.post("", status_code=201, response_model=MusicOrderRead)
@router.post("/", status_code=201, response_model=MusicOrderRead, include_in_schema=False)
async def create_music_order(
    payload: MusicOrderCreateRequest,
    session: Session = Depends(get_session),
):
    return await music_orders_service.create_music_order(session, payload)


@router.get("", response_model=List[MusicOrderRead])
@router.get("/", response_model=List[MusicOrderRead], include_in_schema=False)
async def list_music_orders(
    store_account_id: Optional[int] = Query(default=None),
    provider: Optional[str] = Query(default=None),
    include_excluded: bool = Query(default=True),
    session: Session = Depends(get_session),
):
    return await music_orders_service.list_music_orders(
        session,
        store_account_id=store_account_id,
        provider=provider,
        include_excluded=include_excluded,
    )


@router.post("/sync", response_model=MusicOrderSyncResponse)
async def sync_music_orders(session: Session = Depends(get_session)):
    return await music_orders_service.sync_historical_music_orders(session)


@router.patch("/{order_id}", response_model=MusicOrderRead)
async def update_music_order(
    order_id: int,
    payload: MusicOrderUpdateRequest,
    session: Session = Depends(get_session),
):
    return await music_orders_service.update_music_order(session, order_id, payload)

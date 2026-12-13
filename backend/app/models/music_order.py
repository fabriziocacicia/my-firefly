from datetime import date, datetime, time as dt_time, timezone
from typing import List, Literal, Optional

import sqlalchemy as sa
from pydantic import BaseModel, field_validator
from sqlmodel import Field, Relationship, SQLModel


class MusicOrder(SQLModel, table=True):
    """Persisted multi-track or single-track order on a configured music store."""

    __tablename__ = "music_order"

    id: Optional[int] = Field(default=None, primary_key=True)
    firefly_transaction_id: int = Field(unique=True, index=True)
    store_account_id: int = Field(index=True)
    store_provider: str = Field(index=True)  # beatport | traxsource | qobuz | bandcamp
    source_account_id: Optional[int] = Field(default=None)
    source_account_name: Optional[str] = Field(default=None)
    purchase_date: date = Field(index=True)
    purchase_time: Optional[str] = Field(default=None)  # HH:MM
    group_title: Optional[str] = Field(default=None)
    total_cents: int
    external_order_id: Optional[str] = Field(default=None, index=True)
    origin: str = Field(default="companion", index=True)  # companion | firefly_import
    is_excluded: bool = Field(default=False, index=True)
    notes: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    tracks: List["MusicOrderTrack"] = Relationship(
        back_populates="order", cascade_delete=True
    )


class MusicOrderTrack(SQLModel, table=True):
    """Individual track or album line belonging to a MusicOrder."""

    __tablename__ = "music_order_track"

    id: Optional[int] = Field(default=None, primary_key=True)
    music_order_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("music_order.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    transaction_journal_id: Optional[int] = Field(default=None, index=True)
    position: int = Field(default=0)
    track_name: str
    artist: Optional[str] = Field(default=None)
    title: Optional[str] = Field(default=None)
    audio_format: Optional[str] = Field(default=None)
    item_kind: str = Field(default="track")  # track | album
    amount_cents: int

    order: Optional[MusicOrder] = Relationship(back_populates="tracks")


class MusicStoreInfo(BaseModel):
    id: int
    name: str
    provider: str
    supports_bulk_import: bool
    import_hint: str


class MusicOrderTrackInput(BaseModel):
    track_name: str
    artist: Optional[str] = None
    title: Optional[str] = None
    audio_format: Optional[str] = None
    item_kind: Literal["track", "album"] = "track"
    amount_cents: int = Field(gt=0)

    @field_validator("track_name")
    @classmethod
    def _validate_track_name(cls, value: str) -> str:
        clean = value.strip()
        if not clean:
            raise ValueError("track_name must not be blank")
        return clean

    @field_validator("artist", "title", "audio_format")
    @classmethod
    def _strip_optional(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = value.strip()
        return clean or None


class MusicOrderTrackRead(BaseModel):
    id: Optional[int] = None
    transaction_journal_id: Optional[int] = None
    position: int
    track_name: str
    artist: Optional[str] = None
    title: Optional[str] = None
    audio_format: Optional[str] = None
    item_kind: str
    amount_cents: int


class MusicOrderParseResponse(BaseModel):
    store_account_id: int
    provider: str
    purchase_date: date
    purchase_time: Optional[str] = None
    external_order_id: Optional[str] = None
    group_title: Optional[str] = None
    total_cents: int
    tracks: List[MusicOrderTrackRead]
    warnings: List[str] = []
    duplicate_warning: Optional[str] = None


class MusicOrderCreateRequest(BaseModel):
    store_account_id: int
    source_account_id: int
    purchase_date: date
    purchase_time: Optional[str] = None
    group_title: Optional[str] = None
    external_order_id: Optional[str] = None
    notes: Optional[str] = None
    tracks: List[MusicOrderTrackInput] = Field(min_length=1)

    @field_validator("purchase_time")
    @classmethod
    def _validate_purchase_time(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = value.strip()
        if not clean:
            return None
        if len(clean) != 5 or clean[2] != ":":
            raise ValueError("purchase_time must use HH:MM format")
        try:
            dt_time.fromisoformat(clean)
        except ValueError as exc:
            raise ValueError("purchase_time must be a valid HH:MM time") from exc
        return clean

    @field_validator("external_order_id", "notes")
    @classmethod
    def _strip_optional_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        clean = value.strip()
        return clean or None


class MusicOrderUpdateRequest(BaseModel):
    is_excluded: Optional[bool] = None
    notes: Optional[str] = None


class MusicOrderRead(BaseModel):
    id: int
    firefly_transaction_id: int
    store_account_id: int
    store_name: str
    store_provider: str
    source_account_id: Optional[int] = None
    source_account_name: Optional[str] = None
    purchase_date: date
    purchase_time: Optional[str] = None
    group_title: Optional[str] = None
    total_cents: int
    external_order_id: Optional[str] = None
    origin: str
    is_excluded: bool
    notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    tracks: List[MusicOrderTrackRead]


class MusicOrderSyncResponse(BaseModel):
    stores_scanned: int
    created: int
    updated: int
    unchanged: int
    skipped_non_track: int

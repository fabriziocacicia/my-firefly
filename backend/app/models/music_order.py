from datetime import date, datetime, timezone
from typing import List, Optional

import sqlalchemy as sa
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

from datetime import datetime, timezone
from typing import Optional

import sqlalchemy as sa
from sqlmodel import SQLModel, Field

from app.models.company import (
    AccountRole,
    AccountRoleType,
    MUSIC_STORE_PROVIDERS,
    AccountMetadataBase,
    AccountMetadata,
    AccountMetadataCreate,
    AccountMetadataUpdate,
    AccountMetadataRead,
)


class RefundAccountMapping(SQLModel, table=True):
    """Confirmed one-to-one link between a Firefly liability and the store expense account it refunds."""

    __tablename__ = "refund_account_mapping"

    liability_account_id: int = Field(primary_key=True)
    store_account_id: int = Field(unique=True, index=True)
    history_status: str = Field(
        default="pending",
        sa_column=sa.Column(sa.String(16), nullable=False, server_default="pending"),
    )  # pending|completed|failed
    history_error: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


__all__ = [
    "AccountRole",
    "AccountRoleType",
    "MUSIC_STORE_PROVIDERS",
    "AccountMetadataBase",
    "AccountMetadata",
    "AccountMetadataCreate",
    "AccountMetadataUpdate",
    "AccountMetadataRead",
    "RefundAccountMapping",
]

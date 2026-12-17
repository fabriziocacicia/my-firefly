from datetime import datetime, timezone
from typing import List, Optional

import sqlalchemy as sa
from sqlmodel import Field, Relationship, SQLModel

from app.models.company import JSONListType
from app.models.person import Person


class SharedSubscription(SQLModel, table=True):
    """Data-driven shared subscription configuration (e.g. Spotify, iCloud+)."""

    __tablename__ = "shared_subscription"
    __table_args__ = (
        sa.Index("ix_shared_subscription_slug", "slug", unique=True),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    slug: str = Field(sa_column=sa.Column(sa.String(32), nullable=False))
    display_name: str = Field(sa_column=sa.Column(sa.String(64), nullable=False))
    title_template: str = Field(sa_column=sa.Column(sa.String(128), nullable=False))
    default_month_offset: int = Field(
        default=0,
        sa_column=sa.Column(sa.Integer(), nullable=False, server_default="0"),
    )
    supports_mixed_credit: bool = Field(
        default=False,
        sa_column=sa.Column(
            sa.Boolean(), nullable=False, server_default=sa.text("0")
        ),
    )
    currency_code: str = Field(
        default="EUR",
        sa_column=sa.Column(sa.String(16), nullable=False, server_default="EUR"),
    )
    total_amount_cents: int = Field(
        default=0,
        sa_column=sa.Column(sa.Integer(), nullable=False, server_default="0"),
    )
    self_weight: int = Field(
        default=1,
        sa_column=sa.Column(sa.Integer(), nullable=False, server_default="1"),
    )
    default_rounding_target_person_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("person.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    personal_expense_account_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(sa.Integer(), nullable=True),
    )
    bill_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(sa.Integer(), nullable=True),
    )
    credit_asset_account_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(sa.Integer(), nullable=True),
    )
    last_fallback_asset_account_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(sa.Integer(), nullable=True),
    )
    personal_category_name: Optional[str] = Field(
        default=None,
        sa_column=sa.Column(sa.String(128), nullable=True),
    )
    member_category_name: Optional[str] = Field(
        default=None,
        sa_column=sa.Column(sa.String(128), nullable=True),
    )
    personal_tags: List[str] = Field(
        default_factory=list,
        sa_column=sa.Column(JSONListType(), nullable=False, server_default="[]"),
    )
    member_tags: List[str] = Field(
        default_factory=list,
        sa_column=sa.Column(JSONListType(), nullable=False, server_default="[]"),
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    members: List["SharedSubscriptionMember"] = Relationship(
        back_populates="subscription",
        sa_relationship_kwargs={
            "cascade": "all, delete-orphan",
            "order_by": "[SharedSubscriptionMember.sort_order, SharedSubscriptionMember.id]",
        },
    )


class SharedSubscriptionMember(SQLModel, table=True):
    """Co-subscriber membership with integer weight linking a Person to a SharedSubscription."""

    __tablename__ = "shared_subscription_member"
    __table_args__ = (
        sa.Index(
            "uq_shared_subscription_member_sub_person",
            "subscription_id",
            "person_id",
            unique=True,
        ),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    subscription_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("shared_subscription.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    person_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("person.id", ondelete="RESTRICT"),
            nullable=False,
            index=True,
        )
    )
    weight: int = Field(
        default=1,
        sa_column=sa.Column(sa.Integer(), nullable=False, server_default="1"),
    )
    sort_order: int = Field(
        default=0,
        sa_column=sa.Column(sa.Integer(), nullable=False, server_default="0"),
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    subscription: Optional[SharedSubscription] = Relationship(back_populates="members")
    person: Optional[Person] = Relationship()

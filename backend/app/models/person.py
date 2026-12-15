from datetime import datetime, timezone
from enum import Enum
from typing import List, Optional

import sqlalchemy as sa
from sqlmodel import Field, Relationship, SQLModel


class PersonAccountType(str, Enum):
    EXPENSE = "expense"
    LIABILITY = "liability"
    REVENUE = "revenue"


class PersonAccountTypeDecorator(sa.TypeDecorator):
    """
    SQLAlchemy TypeDecorator storing PersonAccountType as lowercase VARCHAR(16)
    and deserializing case-insensitively to the PersonAccountType enum.
    """

    impl = sa.String(16)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if isinstance(value, PersonAccountType):
            return value.value
        if value is None:
            raise ValueError("PersonAccountType cannot be None")
        val_str = str(value).strip().lower()
        return PersonAccountType(val_str).value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        val_str = str(value).strip().lower()
        for member in PersonAccountType:
            if member.value == val_str or member.name.lower() == val_str:
                return member
        raise ValueError(f"Invalid PersonAccountType value: {value!r}")


class Person(SQLModel, table=True):
    """First-class local Person entity linking Firefly III accounts across types and currencies."""

    __tablename__ = "person"
    __table_args__ = (
        sa.Index("ix_person_normalized_name", "normalized_name", unique=True),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    display_name: str = Field(sa_column=sa.Column(sa.String(), nullable=False))
    normalized_name: str = Field(sa_column=sa.Column(sa.String(), nullable=False))
    notes: Optional[str] = Field(default=None)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    account_links: List["PersonAccountLink"] = Relationship(
        back_populates="person",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )


class PersonAccountLink(SQLModel, table=True):
    """Link between a Person and a Firefly III account (max 1 Person/account, max 1/type+currency)."""

    __tablename__ = "person_account_link"
    __table_args__ = (
        sa.Index(
            "uq_person_account_link_type_currency",
            "person_id",
            "account_type",
            "currency_code",
            unique=True,
        ),
    )

    firefly_account_id: int = Field(primary_key=True)
    person_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("person.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    account_type: PersonAccountType = Field(
        sa_column=sa.Column(PersonAccountTypeDecorator(), nullable=False, index=True)
    )
    currency_code: str = Field(sa_column=sa.Column(sa.String(16), nullable=False))
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    person: Optional[Person] = Relationship(back_populates="account_links")

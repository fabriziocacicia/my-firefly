from datetime import datetime, date, timezone
from typing import Literal, Optional
import sqlalchemy as sa
from pydantic import model_validator
from sqlmodel import SQLModel, Field, Relationship
from app.models.product import Product, ProductRead
from app.models.receipt import ReceiptItem


class SplitMergeGroup(SQLModel, table=True):
    __tablename__ = "split_merge_group"

    id: Optional[int] = Field(default=None, primary_key=True)
    product_id: int = Field(
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("product.id", ondelete="CASCADE"),
            nullable=False,
            index=True,
        )
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class PriceRecordBase(SQLModel):
    product_id: int = Field(foreign_key="product.id", index=True)
    firefly_account_id: int = Field(index=True)
    recorded_date: date = Field(default_factory=date.today, index=True)

    # Pricing fields
    regular_price: float = Field(description="Regular / baseline shelf price (€)")
    paid_price: float = Field(description="Actual price paid (€)")
    is_discount: bool = Field(default=False, index=True)
    discount_type: Optional[str] = Field(default=None)  # e.g. "percentage", "3x2", "coupon", "markdown"
    discount_note: Optional[str] = Field(default=None)

    # Quantity & Normalized price
    quantity: Optional[float] = Field(default=None, gt=0)
    unit: str = Field(default="pcs")  # g, kg, ml, l, pcs
    package_size: Optional[float] = Field(default=None)
    normalized_unit_price: Optional[float] = Field(default=None, description="Calculated €/kg or €/L or €/pc")
    normalized_regular_price: Optional[float] = Field(default=None, description="Normalized regular shelf price (€/kg, €/L, €/pc)")

    # External reference & verification
    firefly_transaction_id: Optional[int] = Field(default=None, index=True)
    transaction_journal_id: Optional[int] = Field(default=None, index=True, unique=True)
    source_type: str = Field(default="receipt")  # "receipt" | "manual" | "firefly_sync"
    verification_status: str = Field(default="verified", index=True)  # "missing" | "needs_review" | "verified"
    notes: Optional[str] = Field(default=None)


class PriceRecord(PriceRecordBase, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    merged_into_group_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("split_merge_group.id", ondelete="SET NULL"),
            nullable=True,
            index=True,
        ),
    )
    merge_group_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("split_merge_group.id", ondelete="CASCADE"),
            nullable=True,
            unique=True,
            index=True,
        ),
    )
    receipt_item_id: Optional[int] = Field(
        default=None,
        sa_column=sa.Column(
            sa.Integer(),
            sa.ForeignKey("receiptitem.id"),
            nullable=True,
            unique=True,
            index=True,
        ),
    )

    product: Optional[Product] = Relationship()
    receipt_item: Optional[ReceiptItem] = Relationship()


class PriceRecordCreate(PriceRecordBase):
    quantity: float = Field(default=1.0, gt=0)


class PriceRecordUpdate(SQLModel):
    quantity: Optional[float] = Field(default=None, gt=0)
    unit: Optional[Literal["g", "kg", "ml", "l", "pcs"]] = None
    is_discount: Optional[bool] = None
    regular_price: Optional[float] = Field(default=None, gt=0)
    notes: Optional[str] = None
    confirm_verified: bool = True

    @model_validator(mode="after")
    def _reject_null_required_fields(self) -> "PriceRecordUpdate":
        sent = self.model_fields_set
        for field_name in ("quantity", "unit", "is_discount", "regular_price", "confirm_verified"):
            if field_name in sent and getattr(self, field_name) is None:
                raise ValueError(f"Field '{field_name}' cannot be null")
        return self


class PriceRecordMergeRequest(SQLModel):
    product_id: int
    price_record_ids: list[int]


class PriceRecordRead(PriceRecordBase):
    id: int
    created_at: datetime
    product: Optional[ProductRead] = None
    receipt_line_total: Optional[float] = None
    store_name: str = ""
    recorded_time: Optional[str] = None
    merge_group_id: Optional[int] = None
    merged_split_count: int = 0
    merged_part_prices: list[float] = Field(default_factory=list)


class DealAnalysisRead(SQLModel):
    current_price: float
    regular_price: float
    discount_pct: float
    all_time_low: float
    baseline_regular_price: float
    deal_rating: Literal["ALL_TIME_LOW", "GREAT_DEAL", "GOOD_DEAL", "REGULAR"]
    normalized_current_price: Optional[float] = None
    normalized_all_time_low: Optional[float] = None
    normalized_baseline_regular_price: Optional[float] = None


class ProductPriceSummary(SQLModel):
    product_id: int
    record_count: int
    latest_recorded_date: Optional[date] = None
    latest_paid_price: Optional[float] = None
    latest_normalized_unit_price: Optional[float] = None
    normalized_unit_label: str
    analysis: Optional[DealAnalysisRead] = None

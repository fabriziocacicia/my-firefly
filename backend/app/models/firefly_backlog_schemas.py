from datetime import date
from typing import List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, PositiveInt, field_validator, model_validator


class CategoryBacklogCount(BaseModel):
    category_name: Optional[str] = None
    count: int


class ChainFilterOption(BaseModel):
    id: int
    name: str
    count: int


class StoreFilterOption(BaseModel):
    account_id: int
    name: str
    company_id: Optional[int] = None
    count: int


class BacklogGroup(BaseModel):
    normalized_description: str
    sample_description: str
    category_name: Optional[str] = None
    occurrence_count: int
    total_amount: float
    latest_date: date
    sample_stores: List[str] = []
    sample_tags: List[str] = []
    journal_ids: List[int] = []
    suggested_product_id: Optional[int] = None
    suggested_product_name: Optional[str] = None
    suggested_scope: Optional[str] = None
    linked_product_id: Optional[int] = None
    linked_product_name: Optional[str] = None
    chain_count: int = 0
    store_count: int = 0


class BacklogResponse(BaseModel):
    total_unassociated: int
    linked_count: int = 0
    ignored_count: int
    needs_attention_count: int = 0
    # Number of open cases in the refund review queue.
    refund_review_count: int = 0
    category_counts: List[CategoryBacklogCount]
    available_chains: List[ChainFilterOption] = []
    available_stores: List[StoreFilterOption] = []
    groups: List[BacklogGroup]


class AttentionSplitItem(BaseModel):
    price_record_id: int
    product_id: int
    product_name: str
    brand_name: Optional[str] = None
    sale_mode: str
    default_unit: str
    transaction_journal_id: Optional[int] = None
    firefly_transaction_id: Optional[int] = None
    split_description: Optional[str] = None
    category_name: Optional[str] = None
    firefly_account_id: int
    store_name: str
    company_id: Optional[int] = None
    company_name: Optional[str] = None
    recorded_date: date
    paid_price: float
    regular_price: float
    is_discount: bool
    quantity: Optional[float] = None
    unit: str
    package_size: Optional[float] = None
    normalized_unit_price: Optional[float] = None
    normalized_regular_price: Optional[float] = None
    verification_status: str
    notes: Optional[str] = None


class AttentionQueueResponse(BaseModel):
    missing_count: int
    needs_review_count: int
    available_chains: List[ChainFilterOption] = []
    available_stores: List[StoreFilterOption] = []
    items: List[AttentionSplitItem]


class SplitPriceSummary(BaseModel):
    id: int
    quantity: Optional[float] = None
    unit: str
    package_size: Optional[float] = None
    regular_price: float
    paid_price: float
    is_discount: bool
    normalized_unit_price: Optional[float] = None
    normalized_regular_price: Optional[float] = None
    verification_status: str
    notes: Optional[str] = None


class BacklogSplitDetail(BaseModel):
    transaction_journal_id: int
    firefly_transaction_id: int
    tx_date: date
    amount: float
    description: str
    tags: List[str] = []
    linked_product_id: Optional[int] = None
    linked_product_name: Optional[str] = None
    is_ignored: bool
    price_record: Optional[SplitPriceSummary] = None


class BacklogStoreBucket(BaseModel):
    firefly_account_id: Optional[int] = None
    store_name: str
    company_id: Optional[int] = None
    occurrence_count: int
    total_amount: float
    journal_ids: List[int] = []
    suggested_product_id: Optional[int] = None
    suggested_product_name: Optional[str] = None
    suggested_scope: Optional[str] = None
    splits: List[BacklogSplitDetail] = []


class BacklogChainBucket(BaseModel):
    company_id: int
    company_name: str
    occurrence_count: int
    total_amount: float
    journal_ids: List[int] = []
    suggested_product_id: Optional[int] = None
    suggested_product_name: Optional[str] = None
    suggested_scope: Optional[str] = None
    stores: List[BacklogStoreBucket] = []


class BacklogSplitsResponse(BaseModel):
    normalized_description: str
    category_name: Optional[str] = None
    status: Literal["unassociated", "linked", "ignored"]
    occurrence_count: int
    total_amount: float
    chains: List[BacklogChainBucket] = []
    unchained_stores: List[BacklogStoreBucket] = []


class BacklogLinkRequest(BaseModel):
    product_id: int
    transaction_journal_ids: List[int] = Field(min_length=1)
    alias_scope: Literal["auto", "global", "chain", "store", "none"] = "auto"


class BacklogIgnoreRequest(BaseModel):
    transaction_journal_ids: List[int] = Field(min_length=1)
    ignored: bool = True


class BacklogUnlinkRequest(BaseModel):
    transaction_journal_ids: List[int] = Field(min_length=1)


class RefundCandidate(BaseModel):
    # A receipt line candidate has receipt_item_id; a historical purchase candidate has purchase_journal_id.
    receipt_item_id: int | None = None
    purchase_journal_id: int | None = None
    product_id: int
    product_name: str
    quantity: float
    line_total: float
    regular_price: float | None
    is_discount: bool
    # partial_refund only: the paid price each basis would record.
    checkout_paid_price: float | None = None
    net_paid_price: float | None = None


class OrphanPriceLine(BaseModel):
    receipt_id: int
    receipt_item_id: int
    paid_price: float


class OrphanPrice(BaseModel):
    price_record_id: int
    paid_price: float
    verification_status: str
    notes: str | None


class RefundReviewCase(BaseModel):
    kind: Literal["ambiguous_receipt", "unmatched_receipt", "partial_receipt", "partial_merge", "unmatched_price",
                  "orphan_price", "partial_refund", "partial_return"]
    journal_ids: list[int]
    store_account_id: int | None
    purchase_date: date | None
    description: str
    amount: float | None = None
    firefly_transaction_id: int | None = None
    receipt_id: int | None = None
    receipt_item_id: int | None = None
    merge_group_id: int | None = None
    returned_units: int | None = Field(default=None, exclude_if=lambda value: value is None)
    total_units: int | None = Field(default=None, exclude_if=lambda value: value is None)
    candidates: list[RefundCandidate] = Field(default_factory=list)
    # orphan_price only: the store, day and product group's unpriced lines and unlinked prices,
    # and how many of those prices are surplus.
    lines: list[OrphanPriceLine] = Field(default_factory=list)
    prices: list[OrphanPrice] = Field(default_factory=list)
    orphan_count: int = 0


class RefundReviewPage(BaseModel):
    total: int
    items: list[RefundReviewCase]


class RefundReviewSelection(BaseModel):
    receipt_item_id: int = Field(gt=0)


class PartialRefundAnswer(BaseModel):
    """One receipt line or historical purchase with its basis, or historical None of these."""

    model_config = ConfigDict(extra="forbid")

    purchase_journal_id: PositiveInt | None = None
    receipt_item_id: PositiveInt | None = None
    basis: Literal["checkout", "net"] | None = None
    none_of_these: Literal[True] | None = None

    @model_validator(mode="after")
    def _one_answer(self) -> "PartialRefundAnswer":
        given = (self.purchase_journal_id is not None, self.receipt_item_id is not None,
                 self.basis is not None, self.none_of_these is not None)
        if given not in {(True, False, True, False), (False, True, True, False), (False, False, False, True)}:
            raise ValueError("Answer either purchase_journal_id or receipt_item_id with basis, or none_of_these alone")
        return self


class PartialReturnAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    journal_ids: list[PositiveInt] = Field(min_length=1)

    @field_validator("journal_ids")
    @classmethod
    def _distinct(cls, ids: list[int]) -> list[int]:
        if len(set(ids)) != len(ids):
            raise ValueError("journal_ids must not repeat a returned unit")
        return ids


class OrphanPriceDeletion(BaseModel):
    # Keeps the IDs within one `IN (...)` query, far below SQLite's variable limit.
    price_record_ids: list[PositiveInt] = Field(min_length=1, max_length=500)

    @field_validator("price_record_ids")
    @classmethod
    def _distinct(cls, ids: list[int]) -> list[int]:
        if len(set(ids)) != len(ids):
            raise ValueError("price_record_ids must not repeat a price")
        return ids

from datetime import date, datetime, time as dt_time
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlmodel import Session

from app.core.database import get_session
from app.services.shared_subscriptions import (
    EnrichedSubscriptionData,
    ExecutionResult,
    SubscriptionPlanResult,
    build_subscription_execution_plan,
    enrich_subscription,
    enrich_subscriptions,
    ensure_builtin_subscriptions,
    execute_subscription_plan,
    get_subscription_by_slug,
    save_subscription_config,
)

router = APIRouter(prefix="/shared-subscriptions", tags=["Shared Subscriptions"])


class SharedSubscriptionMemberConfigItem(BaseModel):
    person_id: int = Field(gt=0)
    weight: int = Field(ge=1)


class SharedSubscriptionConfigUpdate(BaseModel):
    currency_code: str = "EUR"
    total_amount_cents: int = Field(ge=1)
    self_weight: int = Field(ge=1)
    default_rounding_target_person_id: Optional[int] = Field(default=None, gt=0)
    personal_expense_account_id: int = Field(gt=0)
    bill_id: Optional[int] = Field(default=None, gt=0)
    credit_asset_account_id: Optional[int] = Field(default=None, gt=0)
    personal_category_name: Optional[str] = None
    member_category_name: Optional[str] = None
    personal_tags: List[str] = []
    member_tags: List[str] = []
    members: List[SharedSubscriptionMemberConfigItem] = []


class MonthlyMemberOverride(BaseModel):
    person_id: int = Field(gt=0)
    weight: int = Field(ge=0)


class SubscriptionPreviewRequest(BaseModel):
    charge_date: date
    charge_time: dt_time
    billing_month: int = Field(ge=1, le=12)
    billing_year: int = Field(ge=2000, le=2100)
    fallback_asset_account_id: Optional[int] = Field(default=None, gt=0)
    credit_amount_cents: int = Field(default=0, ge=0)
    rounding_target_person_id: Optional[int] = Field(default=None, gt=0)
    override_total_amount_cents: Optional[int] = Field(default=None, ge=1)
    override_self_weight: Optional[int] = Field(default=None, ge=0)
    member_overrides: Optional[List[MonthlyMemberOverride]] = None


class SubscriptionExecuteRequest(SubscriptionPreviewRequest):
    allow_duplicate: bool = False


class SharedSubscriptionMemberRead(BaseModel):
    person_id: int
    display_name: str
    weight: int
    sort_order: int
    liability_account_id: Optional[int] = None
    liability_account_name: Optional[str] = None
    has_valid_liability: bool


class SharedSubscriptionRead(BaseModel):
    id: int
    slug: str
    display_name: str
    title_template: str
    default_month_offset: int
    supports_mixed_credit: bool
    currency_code: str
    total_amount_cents: int
    self_weight: int
    default_rounding_target_person_id: Optional[int] = None
    personal_expense_account_id: Optional[int] = None
    personal_expense_account_name: Optional[str] = None
    bill_id: Optional[int] = None
    bill_name: Optional[str] = None
    credit_asset_account_id: Optional[int] = None
    credit_asset_account_name: Optional[str] = None
    live_credit_balance_cents: Optional[int] = None
    last_fallback_asset_account_id: Optional[int] = None
    last_fallback_asset_account_name: Optional[str] = None
    personal_category_name: Optional[str] = None
    member_category_name: Optional[str] = None
    personal_tags: List[str] = []
    member_tags: List[str] = []
    is_configured: bool
    missing_config_reasons: List[str] = []
    firefly_enriched: bool = True
    members: List[SharedSubscriptionMemberRead] = []
    created_at: datetime
    updated_at: datetime


class ParticipantShareRead(BaseModel):
    recipient_key: str
    person_id: Optional[int] = None
    display_name: str
    weight: int
    amount_cents: int
    is_rounding_recipient: bool
    destination_account_id: int
    destination_account_name: str
    is_self: bool


class PlannedSplitRead(BaseModel):
    recipient_key: str
    display_name: str
    is_self: bool
    amount_cents: int
    destination_account_id: int
    destination_account_name: str
    category_name: Optional[str] = None
    bill_id: Optional[int] = None
    tags: List[str] = []


class PlannedTransactionGroupRead(BaseModel):
    role: Literal["credit", "card"]
    source_account_id: int
    source_account_name: str
    total_cents: int
    splits: List[PlannedSplitRead]


class PlannerWarningRead(BaseModel):
    code: str
    message: str


class DuplicateMatchRead(BaseModel):
    transaction_group_id: int
    date: str
    amount: str
    description: str
    source_name: Optional[str] = None


class SubscriptionPreviewResponse(BaseModel):
    description: str
    charge_timestamp: str
    total_amount_cents: int
    credit_amount_cents: int
    card_amount_cents: int
    unit_ceil_cents: int
    remainder_cents: int
    active_rounding_target_person_id: Optional[int] = None
    shares: List[ParticipantShareRead]
    planned_transactions: List[PlannedTransactionGroupRead]
    warnings: List[PlannerWarningRead] = []
    duplicate_matches: List[DuplicateMatchRead] = []
    requires_duplicate_confirmation: bool


class CreatedTransactionSummaryRead(BaseModel):
    role: Literal["credit", "card"]
    firefly_transaction_id: Optional[int] = None
    source_account_id: int
    source_account_name: str
    total_cents: int
    split_count: int


class SubscriptionExecuteResponse(BaseModel):
    slug: str
    description: str
    charge_timestamp: str
    total_amount_cents: int
    credit_amount_cents: int
    card_amount_cents: int
    transactions_created: int
    created_transactions: List[CreatedTransactionSummaryRead]
    warnings: List[PlannerWarningRead] = []


def _to_subscription_read(data: EnrichedSubscriptionData) -> SharedSubscriptionRead:
    sub = data.subscription
    return SharedSubscriptionRead(
        id=sub.id,  # type: ignore[arg-type]
        slug=sub.slug,
        display_name=sub.display_name,
        title_template=sub.title_template,
        default_month_offset=sub.default_month_offset,
        supports_mixed_credit=sub.supports_mixed_credit,
        currency_code=sub.currency_code,
        total_amount_cents=sub.total_amount_cents,
        self_weight=sub.self_weight,
        default_rounding_target_person_id=sub.default_rounding_target_person_id,
        personal_expense_account_id=sub.personal_expense_account_id,
        personal_expense_account_name=data.personal_expense_account_name,
        bill_id=sub.bill_id,
        bill_name=data.bill_name,
        credit_asset_account_id=sub.credit_asset_account_id,
        credit_asset_account_name=data.credit_asset_account_name,
        live_credit_balance_cents=data.live_credit_balance_cents,
        last_fallback_asset_account_id=sub.last_fallback_asset_account_id,
        last_fallback_asset_account_name=data.last_fallback_asset_account_name,
        personal_category_name=sub.personal_category_name,
        member_category_name=sub.member_category_name,
        personal_tags=list(sub.personal_tags or []),
        member_tags=list(sub.member_tags or []),
        is_configured=data.is_configured,
        missing_config_reasons=data.missing_config_reasons,
        firefly_enriched=data.firefly_enriched,
        members=[
            SharedSubscriptionMemberRead(
                person_id=m.person_id,
                display_name=m.display_name,
                weight=m.weight,
                sort_order=m.sort_order,
                liability_account_id=m.liability_account_id,
                liability_account_name=m.liability_account_name,
                has_valid_liability=m.has_valid_liability,
            )
            for m in data.members
        ],
        created_at=sub.created_at,
        updated_at=sub.updated_at,
    )


def _to_preview_response(plan: SubscriptionPlanResult) -> SubscriptionPreviewResponse:
    return SubscriptionPreviewResponse(
        description=plan.description,
        charge_timestamp=plan.charge_timestamp,
        total_amount_cents=plan.total_amount_cents,
        credit_amount_cents=plan.credit_amount_cents,
        card_amount_cents=plan.card_amount_cents,
        unit_ceil_cents=plan.unit_ceil_cents,
        remainder_cents=plan.remainder_cents,
        active_rounding_target_person_id=plan.active_rounding_target_person_id,
        shares=[
            ParticipantShareRead(
                recipient_key=s.recipient_key,
                person_id=s.person_id,
                display_name=s.display_name,
                weight=s.weight,
                amount_cents=s.amount_cents,
                is_rounding_recipient=s.is_rounding_recipient,
                destination_account_id=s.destination_account_id,
                destination_account_name=s.destination_account_name,
                is_self=s.is_self,
            )
            for s in plan.shares
        ],
        planned_transactions=[
            PlannedTransactionGroupRead(
                role=g.role,
                source_account_id=g.source_account_id,
                source_account_name=g.source_account_name,
                total_cents=g.total_cents,
                splits=[
                    PlannedSplitRead(
                        recipient_key=sp.recipient_key,
                        display_name=sp.display_name,
                        is_self=sp.is_self,
                        amount_cents=sp.amount_cents,
                        destination_account_id=sp.destination_account_id,
                        destination_account_name=sp.destination_account_name,
                        category_name=sp.category_name,
                        bill_id=sp.bill_id,
                        tags=sp.tags,
                    )
                    for sp in g.splits
                ],
            )
            for g in plan.planned_transactions
        ],
        warnings=[PlannerWarningRead(code=w.code, message=w.message) for w in plan.warnings],
        duplicate_matches=[
            DuplicateMatchRead(
                transaction_group_id=d.transaction_group_id,
                date=d.date,
                amount=d.amount,
                description=d.description,
                source_name=d.source_name,
            )
            for d in plan.duplicate_matches
        ],
        requires_duplicate_confirmation=plan.requires_duplicate_confirmation,
    )


def _to_execute_response(result: ExecutionResult) -> SubscriptionExecuteResponse:
    return SubscriptionExecuteResponse(
        slug=result.slug,
        description=result.description,
        charge_timestamp=result.charge_timestamp,
        total_amount_cents=result.total_amount_cents,
        credit_amount_cents=result.credit_amount_cents,
        card_amount_cents=result.card_amount_cents,
        transactions_created=result.transactions_created,
        created_transactions=[
            CreatedTransactionSummaryRead(
                role=tx.role,
                firefly_transaction_id=tx.firefly_transaction_id,
                source_account_id=tx.source_account_id,
                source_account_name=tx.source_account_name,
                total_cents=tx.total_cents,
                split_count=tx.split_count,
            )
            for tx in result.created_transactions
        ],
        warnings=[PlannerWarningRead(code=w.code, message=w.message) for w in result.warnings],
    )


@router.get("", response_model=List[SharedSubscriptionRead])
async def list_shared_subscriptions(session: Session = Depends(get_session)):
    subs = ensure_builtin_subscriptions(session)
    enriched = await enrich_subscriptions(session, subs)
    return [_to_subscription_read(item) for item in enriched]


@router.get("/{slug}", response_model=SharedSubscriptionRead)
async def get_shared_subscription(slug: str, session: Session = Depends(get_session)):
    sub = get_subscription_by_slug(session, slug)
    return _to_subscription_read(await enrich_subscription(session, sub))


@router.put("/{slug}", response_model=SharedSubscriptionRead)
async def update_shared_subscription(
    slug: str,
    payload: SharedSubscriptionConfigUpdate,
    session: Session = Depends(get_session),
):
    sub = await save_subscription_config(
        session,
        slug,
        currency_code=payload.currency_code,
        total_amount_cents=payload.total_amount_cents,
        self_weight=payload.self_weight,
        default_rounding_target_person_id=payload.default_rounding_target_person_id,
        personal_expense_account_id=payload.personal_expense_account_id,
        bill_id=payload.bill_id,
        credit_asset_account_id=payload.credit_asset_account_id,
        personal_category_name=payload.personal_category_name,
        member_category_name=payload.member_category_name,
        personal_tags=payload.personal_tags,
        member_tags=payload.member_tags,
        members=[(m.person_id, m.weight) for m in payload.members],
    )
    return _to_subscription_read(await enrich_subscription(session, sub))


@router.post("/{slug}/preview", response_model=SubscriptionPreviewResponse)
async def preview_shared_subscription(
    slug: str,
    payload: SubscriptionPreviewRequest,
    session: Session = Depends(get_session),
):
    member_overrides = (
        [(m.person_id, m.weight) for m in payload.member_overrides]
        if payload.member_overrides is not None
        else None
    )
    plan = await build_subscription_execution_plan(
        session,
        slug,
        charge_date=payload.charge_date,
        charge_time=payload.charge_time,
        billing_month=payload.billing_month,
        billing_year=payload.billing_year,
        fallback_asset_account_id=payload.fallback_asset_account_id,
        credit_amount_cents=payload.credit_amount_cents,
        rounding_target_person_id=payload.rounding_target_person_id,
        use_default_rounding_target=("rounding_target_person_id" not in payload.model_fields_set),
        override_total_amount_cents=payload.override_total_amount_cents,
        override_self_weight=payload.override_self_weight,
        member_overrides=member_overrides,
        check_duplicates=True,
        strict_duplicates=False,
        strict_sources=False,
    )
    return _to_preview_response(plan)


@router.post("/{slug}/execute", status_code=201, response_model=SubscriptionExecuteResponse)
async def execute_shared_subscription(
    slug: str,
    payload: SubscriptionExecuteRequest,
    session: Session = Depends(get_session),
):
    member_overrides = (
        [(m.person_id, m.weight) for m in payload.member_overrides]
        if payload.member_overrides is not None
        else None
    )
    result = await execute_subscription_plan(
        session,
        slug,
        charge_date=payload.charge_date,
        charge_time=payload.charge_time,
        billing_month=payload.billing_month,
        billing_year=payload.billing_year,
        fallback_asset_account_id=payload.fallback_asset_account_id,
        credit_amount_cents=payload.credit_amount_cents,
        rounding_target_person_id=payload.rounding_target_person_id,
        use_default_rounding_target=("rounding_target_person_id" not in payload.model_fields_set),
        override_total_amount_cents=payload.override_total_amount_cents,
        override_self_weight=payload.override_self_weight,
        member_overrides=member_overrides,
        allow_duplicate=payload.allow_duplicate,
    )
    return _to_execute_response(result)

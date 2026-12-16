from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Literal, Optional, Sequence

from fastapi import HTTPException

ITALIAN_MONTHS: tuple[str, ...] = (
    "Gennaio",
    "Febbraio",
    "Marzo",
    "Aprile",
    "Maggio",
    "Giugno",
    "Luglio",
    "Agosto",
    "Settembre",
    "Ottobre",
    "Novembre",
    "Dicembre",
)


def format_subscription_title(
    title_template: str,
    billing_month: int,
    billing_year: int,
) -> str:
    """Render localized subscription title (e.g. 'Abbonamento iCloud+ Gennaio 2027')."""
    if billing_month < 1 or billing_month > 12:
        raise HTTPException(
            status_code=400, detail=f"billing_month must be between 1 and 12 (got {billing_month})"
        )
    if billing_year < 2000 or billing_year > 2100:
        raise HTTPException(
            status_code=400, detail=f"billing_year out of supported range: {billing_year}"
        )
    month_name = ITALIAN_MONTHS[billing_month - 1]
    return title_template.format(month=month_name, year=billing_year)


def sanitize_tags(tags: Sequence[str]) -> list[str]:
    """Strip whitespace, remove blanks, and deduplicate tags case-insensitively."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in tags:
        val = str(raw).strip()
        if not val:
            continue
        key = val.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(val)
    return cleaned


def clean_optional_category(category: Optional[str]) -> Optional[str]:
    """Strip whitespace from optional Firefly category name, returning None if empty."""
    cleaned = category.strip() if category else ""
    return cleaned or None


@dataclass(frozen=True)
class ParticipantShare:
    """Resolved share allocation for self or a co-subscriber member."""

    recipient_key: str
    person_id: Optional[int]
    display_name: str
    weight: int
    amount_cents: int
    is_rounding_recipient: bool
    destination_account_id: int
    destination_account_name: str
    is_self: bool


@dataclass(frozen=True)
class PlannedSplit:
    """Concrete Firefly split payload descriptor ready for preview & execution."""

    recipient_key: str
    display_name: str
    is_self: bool
    amount_cents: int
    destination_account_id: int
    destination_account_name: str
    category_name: Optional[str]
    bill_id: Optional[int]
    tags: list[str]


@dataclass(frozen=True)
class PlannedTransactionGroup:
    """One Firefly withdrawal group (funded either by credit asset or fallback card)."""

    role: Literal["credit", "card"]
    source_account_id: int
    source_account_name: str
    total_cents: int
    splits: list[PlannedSplit]


@dataclass(frozen=True)
class PlannerWarning:
    """Structured non-fatal warning surfaced during preview/planning."""

    code: str
    message: str


def compute_weighted_cents_shares(
    *,
    total_cents: int,
    weights: Sequence[tuple[str, int]],
    rounding_recipient_key: str,
) -> tuple[int, int, dict[str, int]]:
    """
    Divide total_cents across weighted participants in integer cents.
    Uses unit_ceil = ceil(total_cents / total_weight) and subtracts the rounding
    remainder (unit_ceil * total_weight - total_cents) from rounding_recipient_key.
    """
    if total_cents <= 0:
        raise HTTPException(status_code=400, detail="total_amount_cents must be greater than 0")

    for key, w in weights:
        if w < 0:
            raise HTTPException(status_code=400, detail=f"Weight for '{key}' cannot be negative")

    total_weight = sum(w for _, w in weights)
    if total_weight <= 0:
        raise HTTPException(status_code=400, detail="Total share weight must be at least 1")

    unit_ceil = (total_cents + total_weight - 1) // total_weight
    remainder = unit_ceil * total_weight - total_cents
    shares = {key: weight * unit_ceil for key, weight in weights if weight > 0}
    if rounding_recipient_key not in shares:
        raise HTTPException(
            status_code=400, detail="Rounding target must have weight greater than 0"
        )
    shares[rounding_recipient_key] -= remainder
    if shares[rounding_recipient_key] <= 0:
        raise HTTPException(
            status_code=400,
            detail="Total amount is too small for the configured share weights",
        )
    return unit_ceil, remainder, shares


def _find_whole_member_credit_subset(
    active_members: Sequence[ParticipantShare],
    credit_cents: int,
    self_cents: int,
) -> Optional[tuple[int, set[int]]]:
    """
    Search whole friend-share subset sums S in [max(0, credit_cents - self_cents), credit_cents]
    so no friend IOU needs to be split across Credit and Card transactions.
    """
    reachable: dict[int, tuple[int, ...]] = {0: ()}
    for idx, member in enumerate(active_members):
        amt = member.amount_cents
        for prev_sum, prev_idxs in list(reachable.items()):
            nxt = prev_sum + amt
            if nxt > credit_cents:
                continue
            cand = prev_idxs + (idx,)
            existing = reachable.get(nxt)
            if existing is None or (len(cand), cand) < (len(existing), existing):
                reachable[nxt] = cand

    min_member_sum = max(0, credit_cents - self_cents)
    valid_sums = [s for s in reachable if min_member_sum <= s <= credit_cents]
    if not valid_sums:
        return None

    def _subset_rank(s: int) -> tuple[int, int, int, tuple[int, ...]]:
        idxs = reachable[s]
        prefer_self_only = 0 if (credit_cents <= self_cents and s == 0) else 1
        self_credit_tmp = credit_cents - s
        avoids_splitting_self = 0 if self_credit_tmp in (0, self_cents) else 1
        return (prefer_self_only, avoids_splitting_self, len(idxs), idxs)

    best_sum = min(valid_sums, key=_subset_rank)
    return best_sum, set(reachable[best_sum])


def _pack_fallback_split_member(
    *,
    active_self: Optional[ParticipantShare],
    active_members: Sequence[ParticipantShare],
    credit_cents: int,
    make_split: Callable[[ParticipantShare, int], PlannedSplit],
) -> tuple[list[PlannedSplit], list[PlannedSplit], PlannerWarning]:
    """Consume self completely, pack smallest whole friends, and split the next friend across TXs."""
    credit_splits: list[PlannedSplit] = []
    card_splits: list[PlannedSplit] = []
    rem = credit_cents
    if active_self:
        credit_splits.append(make_split(active_self, active_self.amount_cents))
        rem -= active_self.amount_cents

    ordered_indices = sorted(
        range(len(active_members)), key=lambda i: (active_members[i].amount_cents, i)
    )
    whole_credit_indices: set[int] = set()
    remaining_indices: list[int] = []
    for idx in ordered_indices:
        amt = active_members[idx].amount_cents
        if amt <= rem:
            whole_credit_indices.add(idx)
            rem -= amt
        else:
            remaining_indices.append(idx)

    split_idx = remaining_indices[0]
    split_member = active_members[split_idx]
    credit_part = rem
    card_part = split_member.amount_cents - credit_part
    warning = PlannerWarning(
        code="member_share_split",
        message=(
            f"{split_member.display_name}'s share (€{split_member.amount_cents / 100:.2f}) "
            f"was split across Credit (€{credit_part / 100:.2f}) and Card "
            f"(€{card_part / 100:.2f}) because no whole-share subset matches "
            f"€{credit_cents / 100:.2f}."
        ),
    )

    for idx, member in enumerate(active_members):
        if idx in whole_credit_indices:
            credit_splits.append(make_split(member, member.amount_cents))
        elif idx == split_idx:
            credit_splits.append(make_split(member, credit_part))
            card_splits.append(make_split(member, card_part))
        else:
            card_splits.append(make_split(member, member.amount_cents))

    return credit_splits, card_splits, warning


def plan_mixed_payment(
    *,
    self_share: Optional[ParticipantShare],
    member_shares: Sequence[ParticipantShare],
    credit_cents: int,
    credit_asset_account_id: Optional[int],
    credit_asset_account_name: Optional[str],
    fallback_asset_account_id: Optional[int],
    fallback_asset_account_name: Optional[str],
    personal_category_name: Optional[str],
    member_category_name: Optional[str],
    personal_tags: Sequence[str],
    member_tags: Sequence[str],
    bill_id: Optional[int],
) -> tuple[list[PlannedTransactionGroup], list[PlannerWarning]]:
    """
    Plan 1 or 2 Firefly withdrawal groups covering shares with credit_cents + fallback card.
    When both sources are used, keeps friend shares whole whenever possible by splitting the
    personal self share first and attaching bill_id to both personal splits (Option A).
    """
    active_self = self_share if (self_share and self_share.amount_cents > 0) else None
    active_members = [m for m in member_shares if m.amount_cents > 0]
    all_shares = ([active_self] if active_self else []) + active_members
    total_cents = sum(s.amount_cents for s in all_shares)
    if total_cents <= 0:
        raise HTTPException(status_code=400, detail="Planned total amount must be greater than 0")

    if credit_cents < 0 or credit_cents > total_cents:
        raise HTTPException(
            status_code=400,
            detail=f"credit_amount_cents ({credit_cents}) must be between 0 and {total_cents}",
        )
    if credit_cents > 0 and credit_asset_account_id is None:
        raise HTTPException(
            status_code=400,
            detail="A credit asset account must be configured to apply credit",
        )
    if credit_cents < total_cents and fallback_asset_account_id is None:
        raise HTTPException(
            status_code=400,
            detail="A card / fallback asset account is required when credit does not cover 100%",
        )
    if (
        0 < credit_cents < total_cents
        and credit_asset_account_id == fallback_asset_account_id
    ):
        raise HTTPException(
            status_code=400,
            detail="Credit account and fallback card account must be different for mixed payment",
        )

    personal_tags_clean = list(personal_tags)
    member_tags_clean = list(member_tags)

    def _split_for(share: ParticipantShare, cents: int) -> PlannedSplit:
        if share.is_self:
            return PlannedSplit(
                recipient_key=share.recipient_key,
                display_name=share.display_name,
                is_self=True,
                amount_cents=cents,
                destination_account_id=share.destination_account_id,
                destination_account_name=share.destination_account_name,
                category_name=personal_category_name,
                bill_id=bill_id,
                tags=personal_tags_clean,
            )
        return PlannedSplit(
            recipient_key=share.recipient_key,
            display_name=share.display_name,
            is_self=False,
            amount_cents=cents,
            destination_account_id=share.destination_account_id,
            destination_account_name=share.destination_account_name,
            category_name=member_category_name,
            bill_id=None,
            tags=member_tags_clean,
        )

    credit_name = credit_asset_account_name or (
        f"Account #{credit_asset_account_id}" if credit_asset_account_id else ""
    )
    fallback_name = fallback_asset_account_name or (
        f"Account #{fallback_asset_account_id}" if fallback_asset_account_id else ""
    )

    if credit_cents == 0:
        return (
            [
                PlannedTransactionGroup(
                    role="card",
                    source_account_id=fallback_asset_account_id,  # type: ignore[arg-type]
                    source_account_name=fallback_name,
                    total_cents=total_cents,
                    splits=[_split_for(s, s.amount_cents) for s in all_shares],
                )
            ],
            [],
        )

    if credit_cents == total_cents:
        return (
            [
                PlannedTransactionGroup(
                    role="credit",
                    source_account_id=credit_asset_account_id,  # type: ignore[arg-type]
                    source_account_name=credit_name,
                    total_cents=total_cents,
                    splits=[_split_for(s, s.amount_cents) for s in all_shares],
                )
            ],
            [],
        )

    self_cents = active_self.amount_cents if active_self else 0
    subset = _find_whole_member_credit_subset(active_members, credit_cents, self_cents)
    if subset is not None:
        best_sum, credit_member_indices = subset
        self_credit = credit_cents - best_sum
        self_card = self_cents - self_credit
        credit_splits: list[PlannedSplit] = []
        card_splits: list[PlannedSplit] = []
        if active_self and self_credit > 0:
            credit_splits.append(_split_for(active_self, self_credit))
        if active_self and self_card > 0:
            card_splits.append(_split_for(active_self, self_card))
        for idx, member in enumerate(active_members):
            if idx in credit_member_indices:
                credit_splits.append(_split_for(member, member.amount_cents))
            else:
                card_splits.append(_split_for(member, member.amount_cents))
        warnings: list[PlannerWarning] = []
    else:
        credit_splits, card_splits, fallback_warning = _pack_fallback_split_member(
            active_self=active_self,
            active_members=active_members,
            credit_cents=credit_cents,
            make_split=_split_for,
        )
        warnings = [fallback_warning]

    return (
        [
            PlannedTransactionGroup(
                role="credit",
                source_account_id=credit_asset_account_id,  # type: ignore[arg-type]
                source_account_name=credit_name,
                total_cents=credit_cents,
                splits=credit_splits,
            ),
            PlannedTransactionGroup(
                role="card",
                source_account_id=fallback_asset_account_id,  # type: ignore[arg-type]
                source_account_name=fallback_name,
                total_cents=total_cents - credit_cents,
                splits=card_splits,
            ),
        ],
        warnings,
    )

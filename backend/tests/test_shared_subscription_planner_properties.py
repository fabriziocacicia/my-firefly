from collections import defaultdict
from itertools import product

from fastapi import HTTPException
from hypothesis import assume, given, settings, strategies as st
import pytest

from app.services.shared_subscription_planner import (
    ITALIAN_MONTHS,
    ParticipantShare,
    clean_optional_category,
    compute_weighted_cents_shares,
    format_subscription_title,
    plan_mixed_payment,
    sanitize_tags,
)


def _share(
    recipient_key: str,
    amount_cents: int,
    *,
    is_self: bool,
    destination_account_id: int,
) -> ParticipantShare:
    return ParticipantShare(
        recipient_key=recipient_key,
        person_id=None if is_self else destination_account_id,
        display_name=recipient_key,
        weight=1,
        amount_cents=amount_cents,
        is_rounding_recipient=is_self,
        destination_account_id=destination_account_id,
        destination_account_name=f"Dest {destination_account_id}",
        is_self=is_self,
    )


@given(
    total_cents=st.integers(min_value=1, max_value=1_000_000),
    weights_list=st.lists(
        st.integers(min_value=0, max_value=10), min_size=1, max_size=10
    ),
    rounding_idx_seed=st.integers(min_value=0, max_value=100),
)
def test_compute_weighted_cents_shares_conservation_and_monotonicity(
    total_cents: int, weights_list: list[int], rounding_idx_seed: int
) -> None:
    positive_indices = [i for i, w in enumerate(weights_list) if w > 0]
    assume(len(positive_indices) >= 1)

    weights = [(f"p{i}", w) for i, w in enumerate(weights_list)]
    rounding_idx = positive_indices[rounding_idx_seed % len(positive_indices)]
    rounding_key = f"p{rounding_idx}"
    rounding_weight = weights_list[rounding_idx]
    total_weight = sum(weights_list)
    unit_ceil = (total_cents + total_weight - 1) // total_weight
    remainder = unit_ceil * total_weight - total_cents

    if rounding_weight * unit_ceil - remainder <= 0:
        with pytest.raises(HTTPException) as exc_info:
            compute_weighted_cents_shares(
                total_cents=total_cents,
                weights=weights,
                rounding_recipient_key=rounding_key,
            )
        assert exc_info.value.status_code == 400
        return

    got_unit, got_rem, shares = compute_weighted_cents_shares(
        total_cents=total_cents,
        weights=weights,
        rounding_recipient_key=rounding_key,
    )
    assert got_unit == unit_ceil
    assert got_rem == remainder
    assert 0 <= got_rem < total_weight
    assert sum(shares.values()) == total_cents

    expected_keys = {f"p{i}" for i in positive_indices}
    assert set(shares.keys()) == expected_keys
    assert all(v > 0 for v in shares.values())

    non_rounding = [(w, shares[f"p{i}"]) for i, w in enumerate(weights_list) if w > 0 and i != rounding_idx]
    for w, amount in non_rounding:
        assert amount == w * got_unit
    for (w1, a1), (w2, a2) in product(non_rounding, non_rounding):
        if w1 <= w2:
            assert a1 <= a2


@given(
    total_cents=st.integers(min_value=-1000, max_value=0),
    weights_list=st.lists(st.integers(min_value=1, max_value=5), min_size=1, max_size=5),
)
def test_compute_weighted_cents_shares_rejects_non_positive_total(
    total_cents: int, weights_list: list[int]
) -> None:
    weights = [(f"p{i}", w) for i, w in enumerate(weights_list)]
    with pytest.raises(HTTPException) as exc_info:
        compute_weighted_cents_shares(
            total_cents=total_cents,
            weights=weights,
            rounding_recipient_key="p0",
        )
    assert exc_info.value.status_code == 400


@given(
    total_cents=st.integers(min_value=1, max_value=10_000),
    weights_list=st.lists(st.integers(min_value=0, max_value=5), min_size=1, max_size=6),
    bad_idx=st.integers(min_value=0, max_value=10),
)
def test_compute_weighted_cents_shares_rejects_negative_or_zero_weights(
    total_cents: int, weights_list: list[int], bad_idx: int
) -> None:
    idx = bad_idx % len(weights_list)
    neg_weights = list(weights_list)
    neg_weights[idx] = -1
    with pytest.raises(HTTPException) as exc_info:
        compute_weighted_cents_shares(
            total_cents=total_cents,
            weights=[(f"p{i}", w) for i, w in enumerate(neg_weights)],
            rounding_recipient_key="p0",
        )
    assert exc_info.value.status_code == 400

    all_zero = [(f"p{i}", 0) for i in range(len(weights_list))]
    with pytest.raises(HTTPException) as exc_info:
        compute_weighted_cents_shares(
            total_cents=total_cents,
            weights=all_zero,
            rounding_recipient_key="p0",
        )
    assert exc_info.value.status_code == 400


@given(
    total_cents=st.integers(min_value=1, max_value=10_000),
    positive_weights=st.lists(st.integers(min_value=1, max_value=5), min_size=1, max_size=5),
)
def test_compute_weighted_cents_shares_rejects_zero_weight_rounding_target(
    total_cents: int, positive_weights: list[int]
) -> None:
    weights = [(f"p{i}", w) for i, w in enumerate(positive_weights)] + [("zero", 0)]
    with pytest.raises(HTTPException) as exc_info:
        compute_weighted_cents_shares(
            total_cents=total_cents,
            weights=weights,
            rounding_recipient_key="zero",
        )
    assert exc_info.value.status_code == 400


@given(
    self_cents=st.integers(min_value=0, max_value=50_000),
    member_amounts=st.lists(st.integers(min_value=0, max_value=50_000), min_size=0, max_size=8),
    credit_ratio=st.one_of(
        st.just("none"),
        st.just("full"),
        st.integers(min_value=0, max_value=500_000),
    ),
    bill_id=st.one_of(st.none(), st.integers(min_value=1, max_value=999)),
    personal_cat=st.one_of(st.none(), st.just("Subscriptions")),
    member_cat=st.one_of(st.none(), st.just("IOU")),
)
@settings(max_examples=200)
def test_plan_mixed_payment_conservation_and_subset_sum_oracle(
    self_cents: int,
    member_amounts: list[int],
    credit_ratio: str | int,
    bill_id: int | None,
    personal_cat: str | None,
    member_cat: str | None,
) -> None:
    total_cents = self_cents + sum(member_amounts)
    assume(total_cents > 0)

    if credit_ratio == "none":
        credit_cents = 0
    elif credit_ratio == "full":
        credit_cents = total_cents
    else:
        credit_cents = credit_ratio % (total_cents + 1)

    self_share = _share("self", self_cents, is_self=True, destination_account_id=10)
    member_shares = [
        _share(f"m{i}", amt, is_self=False, destination_account_id=100 + i)
        for i, amt in enumerate(member_amounts)
    ]
    groups, warnings = plan_mixed_payment(
        self_share=self_share,
        member_shares=member_shares,
        credit_cents=credit_cents,
        credit_asset_account_id=1,
        credit_asset_account_name="Apple Credit",
        fallback_asset_account_id=2,
        fallback_asset_account_name="Card",
        personal_category_name=personal_cat,
        member_category_name=member_cat,
        personal_tags=["personal"],
        member_tags=["shared"],
        bill_id=bill_id,
    )

    assert sum(g.total_cents for g in groups) == total_cents
    per_recipient: dict[str, int] = defaultdict(int)
    roles_by_recipient: dict[str, set[str]] = defaultdict(set)

    for group in groups:
        assert group.total_cents > 0
        assert sum(s.amount_cents for s in group.splits) == group.total_cents
        for split in group.splits:
            assert split.amount_cents > 0
            per_recipient[split.recipient_key] += split.amount_cents
            roles_by_recipient[split.recipient_key].add(group.role)
            if split.is_self:
                assert split.bill_id == bill_id
                assert split.category_name == personal_cat
                assert split.tags == ["personal"]
            else:
                assert split.bill_id is None
                assert split.category_name == member_cat
                assert split.tags == ["shared"]

    expected_by_recipient = {
        k: v
        for k, v in [("self", self_cents), *[(f"m{i}", a) for i, a in enumerate(member_amounts)]]
        if v > 0
    }
    assert dict(per_recipient) == expected_by_recipient

    if credit_cents == 0:
        assert [g.role for g in groups] == ["card"]
        assert warnings == []
        return
    if credit_cents == total_cents:
        assert [g.role for g in groups] == ["credit"]
        assert warnings == []
        return

    assert [g.role for g in groups] == ["credit", "card"]
    assert groups[0].total_cents == credit_cents
    assert groups[1].total_cents == total_cents - credit_cents

    # Brute-force subset-sum oracle on active members (N <= 8).
    active_member_amts = [a for a in member_amounts if a > 0]
    min_sum = max(0, credit_cents - self_cents)
    exists_whole = False
    for mask in range(1 << len(active_member_amts)):
        s = sum(
            amt for bit, amt in enumerate(active_member_amts) if (mask >> bit) & 1
        )
        if min_sum <= s <= credit_cents:
            exists_whole = True
            break

    split_members = [
        key for key, roles in roles_by_recipient.items() if key != "self" and len(roles) > 1
    ]
    if exists_whole:
        assert warnings == []
        assert split_members == []
    else:
        assert len(warnings) == 1
        assert warnings[0].code == "member_share_split"
        assert len(split_members) == 1


@given(
    total_cents=st.integers(min_value=2, max_value=10_000),
    offset=st.integers(min_value=1, max_value=5_000),
)
def test_plan_mixed_payment_rejects_invalid_credit_and_accounts(
    total_cents: int, offset: int
) -> None:
    self_share = _share("self", total_cents, is_self=True, destination_account_id=10)

    # Credit out of bounds
    for bad_credit in (-offset, total_cents + offset):
        with pytest.raises(HTTPException) as exc_info:
            plan_mixed_payment(
                self_share=self_share,
                member_shares=[],
                credit_cents=bad_credit,
                credit_asset_account_id=1,
                credit_asset_account_name="Credit",
                fallback_asset_account_id=2,
                fallback_asset_account_name="Card",
                personal_category_name=None,
                member_category_name=None,
                personal_tags=[],
                member_tags=[],
                bill_id=None,
            )
        assert exc_info.value.status_code == 400

    # Same source account for mixed payment
    with pytest.raises(HTTPException) as exc_info:
        plan_mixed_payment(
            self_share=self_share,
            member_shares=[],
            credit_cents=1,
            credit_asset_account_id=5,
            credit_asset_account_name="Same",
            fallback_asset_account_id=5,
            fallback_asset_account_name="Same",
            personal_category_name=None,
            member_category_name=None,
            personal_tags=[],
            member_tags=[],
            bill_id=None,
        )
    assert exc_info.value.status_code == 400


@given(tags=st.lists(st.text(max_size=25), max_size=25))
def test_sanitize_tags_idempotent_and_deduplicates_case_insensitively(
    tags: list[str],
) -> None:
    cleaned = sanitize_tags(tags)
    assert sanitize_tags(cleaned) == cleaned
    assert all(t == t.strip() and t != "" for t in cleaned)
    lowered = [t.lower() for t in cleaned]
    assert len(lowered) == len(set(lowered))

    # Preserves first-seen casing and order
    expected: list[str] = []
    seen: set[str] = set()
    for raw in tags:
        val = str(raw).strip()
        if val and val.lower() not in seen:
            seen.add(val.lower())
            expected.append(val)
    assert cleaned == expected


@given(category=st.one_of(st.none(), st.text(max_size=40)))
def test_clean_optional_category_invariants(category: str | None) -> None:
    cleaned = clean_optional_category(category)
    if category is None or category.strip() == "":
        assert cleaned is None
    else:
        assert cleaned == category.strip()
        assert clean_optional_category(cleaned) == cleaned


@given(
    month=st.integers(min_value=1, max_value=12),
    year=st.integers(min_value=2000, max_value=2100),
)
def test_format_subscription_title_valid_range(month: int, year: int) -> None:
    title = format_subscription_title("Abbonamento {month} {year}", month, year)
    assert title == f"Abbonamento {ITALIAN_MONTHS[month - 1]} {year}"


@given(
    month=st.integers(min_value=-20, max_value=40),
    year=st.integers(min_value=1900, max_value=2200),
)
def test_format_subscription_title_rejects_out_of_range(month: int, year: int) -> None:
    assume(not (1 <= month <= 12 and 2000 <= year <= 2100))
    with pytest.raises(HTTPException) as exc_info:
        format_subscription_title("Abbonamento {month} {year}", month, year)
    assert exc_info.value.status_code == 400

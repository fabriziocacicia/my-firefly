from decimal import Decimal

from hypothesis import given, strategies as st
import pytest

from app.services.vouchers import (
    MAX_VOUCHERS_PER_PURCHASE,
    compute_voucher_balance_status,
    max_vouchers_for_total,
    to_cents,
)


@given(
    cents=st.integers(min_value=-10_000_000, max_value=10_000_000),
    leading_ws=st.text(alphabet=" \t", max_size=3),
    trailing_ws=st.text(alphabet=" \t", max_size=3),
)
def test_to_cents_round_trip_and_negation_symmetry(
    cents: int, leading_ws: str, trailing_ws: str
) -> None:
    dec = Decimal(cents) / Decimal(100)
    formatted = f"{leading_ws}{dec:.2f}{trailing_ws}"
    assert to_cents(formatted) == cents
    assert to_cents(str(dec)) == cents
    assert to_cents(f"{-dec:.2f}") == -cents


@given(base_cents=st.integers(min_value=0, max_value=1_000_000))
def test_to_cents_rounds_half_up_on_half_cent(base_cents: int) -> None:
    # e.g. base_cents=1 -> "0.015" -> 2; base_cents=2 -> "0.025" -> 3
    pos = f"{base_cents // 100}.{base_cents % 100:02d}5"
    assert to_cents(pos) == base_cents + 1
    assert to_cents(f"-{pos}") == -(base_cents + 1)


@pytest.mark.parametrize("empty_value", [None, ""])
def test_to_cents_empty_values_return_zero(empty_value: str | None) -> None:
    assert to_cents(empty_value) == 0


@pytest.mark.parametrize(
    "invalid",
    ["NaN", "Infinity", "-Infinity", "inf", "-inf", "abc", "12.34.56", "€10.00"],
)
def test_to_cents_rejects_non_finite_and_invalid_strings(invalid: str) -> None:
    with pytest.raises(ValueError):
        to_cents(invalid)


@given(
    balance_cents=st.integers(min_value=0, max_value=10_000_000),
    unit_cents=st.integers(min_value=1, max_value=100_000),
)
def test_compute_voucher_balance_status_euclidean_identity(
    balance_cents: int, unit_cents: int
) -> None:
    status = compute_voucher_balance_status(
        balance=f"{balance_cents / 100:.2f}",
        unit_value=f"{unit_cents / 100:.2f}",
    )
    assert status.usable_vouchers * unit_cents + status.remainder_cents == balance_cents
    assert 0 <= status.remainder_cents < unit_cents
    assert status.is_exact_multiple == (status.remainder_cents == 0)
    assert status.balance_discrepancy == round(status.remainder_cents / 100, 2)


@given(
    balance_cents=st.integers(min_value=-10_000_000, max_value=-1),
    unit_cents=st.integers(min_value=1, max_value=100_000),
)
def test_compute_voucher_balance_status_negative_balance(
    balance_cents: int, unit_cents: int
) -> None:
    status = compute_voucher_balance_status(
        balance=f"{balance_cents / 100:.2f}",
        unit_value=f"{unit_cents / 100:.2f}",
    )
    assert status.usable_vouchers == 0
    assert status.is_exact_multiple is False
    assert status.remainder_cents == balance_cents
    assert status.balance_discrepancy == round(balance_cents / 100, 2)


@given(
    balance_cents=st.integers(min_value=-100_000, max_value=100_000),
    unit_cents=st.integers(min_value=-10_000, max_value=0),
)
def test_compute_voucher_balance_status_non_positive_unit_value(
    balance_cents: int, unit_cents: int
) -> None:
    status = compute_voucher_balance_status(
        balance=f"{balance_cents / 100:.2f}",
        unit_value=f"{unit_cents / 100:.2f}",
    )
    assert status.usable_vouchers == 0
    assert status.is_exact_multiple is False
    assert status.remainder_cents == balance_cents


@given(
    total_cents=st.integers(min_value=-100_000, max_value=1_000_000),
    unit_cents=st.integers(min_value=-1_000, max_value=50_000),
    usable=st.integers(min_value=-10, max_value=200),
)
def test_max_vouchers_for_total_bounds_and_maximality(
    total_cents: int, unit_cents: int, usable: int
) -> None:
    k = max_vouchers_for_total(
        total_amount=f"{total_cents / 100:.2f}",
        unit_value=f"{unit_cents / 100:.2f}",
        usable_vouchers=usable,
    )
    assert k >= 0
    if total_cents <= 0 or unit_cents <= 0 or usable <= 0:
        assert k == 0
        return

    assert k <= MAX_VOUCHERS_PER_PURCHASE
    assert k <= usable
    assert k * unit_cents <= total_cents
    assert k == min(MAX_VOUCHERS_PER_PURCHASE, usable) or (k + 1) * unit_cents > total_cents


@given(
    total_cents=st.integers(min_value=1, max_value=100_000),
    extra_total=st.integers(min_value=0, max_value=50_000),
    unit_cents=st.integers(min_value=1, max_value=10_000),
    extra_unit=st.integers(min_value=0, max_value=5_000),
    usable=st.integers(min_value=1, max_value=100),
    extra_usable=st.integers(min_value=0, max_value=50),
)
def test_max_vouchers_for_total_monotonicity(
    total_cents: int,
    extra_total: int,
    unit_cents: int,
    extra_unit: int,
    usable: int,
    extra_usable: int,
) -> None:
    base = max_vouchers_for_total(
        f"{total_cents / 100:.2f}", f"{unit_cents / 100:.2f}", usable
    )
    assert (
        max_vouchers_for_total(
            f"{(total_cents + extra_total) / 100:.2f}",
            f"{unit_cents / 100:.2f}",
            usable,
        )
        >= base
    )
    assert (
        max_vouchers_for_total(
            f"{total_cents / 100:.2f}",
            f"{unit_cents / 100:.2f}",
            usable + extra_usable,
        )
        >= base
    )
    assert (
        max_vouchers_for_total(
            f"{total_cents / 100:.2f}",
            f"{(unit_cents + extra_unit) / 100:.2f}",
            usable,
        )
        <= base
    )

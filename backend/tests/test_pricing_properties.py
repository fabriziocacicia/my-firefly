import math

from hypothesis import given, strategies as st

from app.services.pricing import (
    compute_deal_analysis,
    compute_linked_initial_pricing,
    normalize_unit_price,
    recompute_normalized_prices,
)

DEAL_RANK = {
    "REGULAR": 0,
    "GOOD_DEAL": 1,
    "GREAT_DEAL": 2,
    "ALL_TIME_LOW": 3,
}


@given(
    price=st.floats(min_value=-100.0, max_value=10_000.0, allow_nan=False, allow_infinity=False),
    quantity=st.one_of(
        st.floats(min_value=-100.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=1e-3, max_value=10_000.0, allow_nan=False, allow_infinity=False),
    ),
    unit=st.sampled_from(["g", "gr", "kg", "ml", "l", "lt", "pcs"]),
    package_size=st.one_of(
        st.floats(min_value=-10.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=1e-3, max_value=100.0, allow_nan=False, allow_infinity=False),
    ),
)
def test_normalize_unit_price_none_iff_non_positive(
    price: float, quantity: float, unit: str, package_size: float
) -> None:
    eff_pkg = package_size if package_size > 0 else 1.0
    total_units = quantity * eff_pkg
    result = normalize_unit_price(price, quantity, unit, package_size)
    if price <= 0 or total_units <= 0:
        assert result is None
    else:
        assert result is not None
        assert math.isfinite(result)
        assert result >= 0.0


@given(
    price=st.floats(min_value=0.01, max_value=5_000.0, allow_nan=False, allow_infinity=False),
    base_qty=st.floats(min_value=0.01, max_value=100.0, allow_nan=False, allow_infinity=False),
)
def test_normalize_unit_price_metric_equivalence(price: float, base_qty: float) -> None:
    as_kg = normalize_unit_price(price, base_qty, "kg", 1.0)
    as_g = normalize_unit_price(price, base_qty * 1000.0, "g", 1.0)
    assert as_kg is not None and as_g is not None
    assert abs(as_kg - as_g) <= 0.001

    as_l = normalize_unit_price(price, base_qty, "l", 1.0)
    as_ml = normalize_unit_price(price, base_qty * 1000.0, "ml", 1.0)
    assert as_l is not None and as_ml is not None
    assert abs(as_l - as_ml) <= 0.001


@given(
    price=st.floats(min_value=0.01, max_value=500.0, allow_nan=False, allow_infinity=False),
    quantity=st.floats(min_value=0.1, max_value=500.0, allow_nan=False, allow_infinity=False),
    unit_pair=st.sampled_from([("g", "  GR "), ("kg", " KILO"), ("ml", "Milliliter "), ("l", " LITERS ")]),
    scale=st.integers(min_value=1, max_value=10),
)
def test_normalize_unit_price_alias_case_and_scale_invariance(
    price: float, quantity: float, unit_pair: tuple[str, str], scale: int
) -> None:
    u1, u2 = unit_pair
    r1 = normalize_unit_price(price, quantity, u1, 1.0)
    r2 = normalize_unit_price(price, quantity, u2, 1.0)
    assert r1 == r2

    scaled = normalize_unit_price(price * scale, quantity * scale, u1, 1.0)
    assert r1 is not None and scaled is not None
    assert abs(r1 - scaled) <= 0.001


@given(
    p1=st.floats(min_value=0.01, max_value=500.0, allow_nan=False, allow_infinity=False),
    p_delta=st.floats(min_value=0.0, max_value=500.0, allow_nan=False, allow_infinity=False),
    q1=st.floats(min_value=0.1, max_value=500.0, allow_nan=False, allow_infinity=False),
    q_delta=st.floats(min_value=0.0, max_value=500.0, allow_nan=False, allow_infinity=False),
    unit=st.sampled_from(["g", "kg", "ml", "l", "pcs"]),
)
def test_normalize_unit_price_monotonicity(
    p1: float, p_delta: float, q1: float, q_delta: float, unit: str
) -> None:
    base = normalize_unit_price(p1, q1, unit, 1.0)
    higher_price = normalize_unit_price(p1 + p_delta, q1, unit, 1.0)
    higher_qty = normalize_unit_price(p1, q1 + q_delta, unit, 1.0)
    assert base is not None and higher_price is not None and higher_qty is not None
    assert higher_price >= base
    assert higher_qty <= base


@given(
    paid_price=st.floats(min_value=0.01, max_value=1_000.0, allow_nan=False, allow_infinity=False),
    sale_mode=st.sampled_from(["packaged", "loose_weight"]),
    unit=st.sampled_from(["g", "kg", "ml", "l", "pcs"]),
    package_size=st.one_of(
        st.none(),
        st.floats(min_value=-5.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=1e-3, max_value=500.0, allow_nan=False, allow_infinity=False),
    ),
)
def test_compute_linked_initial_pricing_invariants(
    paid_price: float, sale_mode: str, unit: str, package_size: float | None
) -> None:
    qty, norm, status = compute_linked_initial_pricing(paid_price, sale_mode, unit, package_size)
    if sale_mode == "loose_weight":
        assert (qty, norm, status) == (None, None, "missing")
    else:
        eff_pkg = package_size if package_size and package_size > 0 else 1.0
        assert qty == 1.0
        assert status == "verified"
        assert norm == normalize_unit_price(paid_price, 1.0, unit, eff_pkg)


@given(
    paid_price=st.floats(min_value=0.01, max_value=1_000.0, allow_nan=False, allow_infinity=False),
    extra_regular=st.floats(min_value=0.0, max_value=1_000.0, allow_nan=False, allow_infinity=False),
    quantity=st.one_of(
        st.none(),
        st.floats(min_value=-10.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=1e-3, max_value=500.0, allow_nan=False, allow_infinity=False),
    ),
    unit=st.one_of(st.none(), st.sampled_from(["g", "kg", "ml", "l", "pcs"])),
    pkg=st.one_of(
        st.none(),
        st.floats(min_value=-5.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=1e-3, max_value=100.0, allow_nan=False, allow_infinity=False),
    ),
)
def test_recompute_normalized_prices_invariants(
    paid_price: float,
    extra_regular: float,
    quantity: float | None,
    unit: str | None,
    pkg: float | None,
) -> None:
    regular_price = paid_price + extra_regular
    norm_paid, norm_reg = recompute_normalized_prices(
        paid_price, regular_price, quantity, unit, pkg, "pcs", 1.0
    )
    if quantity is None or quantity <= 0:
        assert (norm_paid, norm_reg) == (None, None)
    else:
        assert norm_paid is not None and norm_reg is not None
        assert norm_paid <= norm_reg


@given(
    current_price=st.floats(min_value=0.01, max_value=1_000.0, allow_nan=False, allow_infinity=False),
    regular_price=st.floats(min_value=0.0, max_value=1_000.0, allow_nan=False, allow_infinity=False),
    history_prices=st.lists(
        st.floats(min_value=0.01, max_value=1_000.0, allow_nan=False, allow_infinity=False),
        max_size=15,
    ),
    history_regular_prices=st.lists(
        st.floats(min_value=0.01, max_value=1_000.0, allow_nan=False, allow_infinity=False),
        max_size=15,
    ),
    data=st.data(),
)
def test_compute_deal_analysis_invariants_and_monotonicity(
    current_price: float,
    regular_price: float,
    history_prices: list[float],
    history_regular_prices: list[float],
    data: st.DataObject,
) -> None:
    result = compute_deal_analysis(
        current_price, regular_price, history_prices, history_regular_prices
    )
    assert 0.0 <= result["discount_pct"] <= 100.0
    if regular_price <= 0 or current_price >= regular_price:
        assert result["discount_pct"] == 0.0
    assert result["deal_rating"] in DEAL_RANK

    expected_low = min(history_prices) if history_prices else current_price
    assert result["all_time_low"] == expected_low

    # Permutation invariance on history lists
    perm_prices = list(data.draw(st.permutations(history_prices)))
    perm_regular = list(data.draw(st.permutations(history_regular_prices)))
    permuted = compute_deal_analysis(current_price, regular_price, perm_prices, perm_regular)
    assert permuted == result

    # Rating monotonicity as current price drops
    lower_price = current_price * 0.5
    lower_result = compute_deal_analysis(
        lower_price, regular_price, history_prices, history_regular_prices
    )
    assert DEAL_RANK[lower_result["deal_rating"]] >= DEAL_RANK[result["deal_rating"]]

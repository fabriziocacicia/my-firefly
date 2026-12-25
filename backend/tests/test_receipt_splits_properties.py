from datetime import date
from itertools import product

from fastapi import HTTPException
from hypothesis import assume, given, settings, strategies as st
import pytest

from app.models.receipt import Receipt, ReceiptItem
from app.services.receipt_splits import (
    _allocate_weighted_cents,
    _expand_billable_split_units,
    _partition_split_units_for_vouchers,
    receipt_payment_parts,
)
from app.services.vouchers import to_cents


def _make_item(
    item_id: int,
    line_total_cents: int,
    *,
    sale_mode: str = "packaged",
    quantity: float = 1.0,
    unit: str = "pcs",
) -> ReceiptItem:
    line_total = round(line_total_cents / 100, 2)
    return ReceiptItem(
        id=item_id,
        receipt_id=1,
        product_id=item_id,
        quantity=quantity,
        unit=unit,
        package_size=1.0,
        paid_price=round(line_total / max(quantity, 1.0), 4),
        line_total=line_total,
        sale_mode=sale_mode,
    )


@given(
    weights=st.lists(st.integers(min_value=1, max_value=10_000), min_size=1, max_size=25),
    extra_cents=st.integers(min_value=0, max_value=500_000),
)
def test_allocate_weighted_cents_conservation_and_monotonicity(
    weights: list[int], extra_cents: int
) -> None:
    target_cents = len(weights) + extra_cents
    allocated = _allocate_weighted_cents(weights, target_cents)
    assert len(allocated) == len(weights)
    assert sum(allocated) == target_cents
    assert all(c >= 1 for c in allocated)

    for (w1, a1), (w2, a2) in product(zip(weights, allocated), zip(weights, allocated)):
        if w1 > w2:
            assert a1 >= a2
        elif w1 == w2:
            assert abs(a1 - a2) <= 1


@given(
    weights=st.lists(st.integers(min_value=1, max_value=5_000), min_size=1, max_size=15),
    extra_cents=st.integers(min_value=0, max_value=100_000),
    scale=st.integers(min_value=1, max_value=10),
)
def test_allocate_weighted_cents_scale_invariance(
    weights: list[int], extra_cents: int, scale: int
) -> None:
    target_cents = len(weights) + extra_cents
    scaled_weights = [w * scale for w in weights]
    assert _allocate_weighted_cents(weights, target_cents) == _allocate_weighted_cents(
        scaled_weights, target_cents
    )


@given(
    count=st.integers(min_value=1, max_value=10),
    shortfall=st.integers(min_value=1, max_value=20),
)
def test_allocate_weighted_cents_rejects_empty_or_too_small_total(
    count: int, shortfall: int
) -> None:
    with pytest.raises(HTTPException) as exc_empty:
        _allocate_weighted_cents([], 100)
    assert exc_empty.value.status_code == 422

    weights = [100] * count
    with pytest.raises(HTTPException) as exc_small:
        _allocate_weighted_cents(weights, count - shortfall)
    assert exc_small.value.status_code == 422


@given(
    line_total_cents=st.integers(min_value=1, max_value=50_000),
    sale_mode=st.sampled_from(["packaged", "loose_weight"]),
    qty=st.integers(min_value=1, max_value=10),
)
def test_expand_billable_split_units_invariants(
    line_total_cents: int, sale_mode: str, qty: int
) -> None:
    unit = "g" if sale_mode == "loose_weight" else "pcs"
    item = _make_item(1, line_total_cents, sale_mode=sale_mode, quantity=float(qty), unit=unit)
    units = _expand_billable_split_units([item])

    if sale_mode == "loose_weight":
        assert len(units) == 1
        assert units[0][1] == max(1, line_total_cents)
        assert units[0][2] == f"{float(qty):g} {unit}"
    else:
        assert len(units) == qty
        amounts = [w for _, w, _ in units]
        assert all(w >= 1 for w in amounts)
        assert all(note == "" for _, _, note in units)
        if line_total_cents >= qty:
            assert sum(amounts) == line_total_cents
            assert max(amounts) - min(amounts) <= 1


@given(
    allocated_cents=st.lists(
        st.integers(min_value=1, max_value=10_000), min_size=1, max_size=20
    ),
    voucher_mode=st.one_of(
        st.just("zero"),
        st.just("exact"),
        st.just("over"),
        st.integers(min_value=1, max_value=200_000),
    ),
)
def test_partition_split_units_for_vouchers_conservation_and_boundary(
    allocated_cents: list[int], voucher_mode: str | int
) -> None:
    total = sum(allocated_cents)
    units = [(_make_item(i + 1, c), c, "") for i, c in enumerate(allocated_cents)]

    if voucher_mode == "zero":
        voucher_cents = 0
    elif voucher_mode == "exact":
        voucher_cents = total
    elif voucher_mode == "over":
        voucher_cents = total + 500
    else:
        assume(total > 1)
        voucher_cents = 1 + (voucher_mode % (total - 1))

    voucher, card = _partition_split_units_for_vouchers(units, allocated_cents, voucher_cents)

    assert all(c > 0 for _, c, _ in voucher)
    assert all(c > 0 for _, c, _ in card)

    if voucher_cents <= 0:
        assert voucher == []
        assert sum(c for _, c, _ in card) == total
        assert len(card) == len(allocated_cents)
        return

    if voucher_cents >= total:
        assert card == []
        assert sum(c for _, c, _ in voucher) == total
        assert len(voucher) == len(allocated_cents)
        return

    assert sum(c for _, c, _ in voucher) == voucher_cents
    assert sum(c for _, c, _ in card) == total - voucher_cents
    assert len(allocated_cents) <= len(voucher) + len(card) <= len(allocated_cents) + 1

    has_boundary_split = len(voucher) + len(card) == len(allocated_cents) + 1
    voucher_markers = sum("[Voucher]" in note for _, _, note in voucher)
    card_markers = sum("[Card Remainder]" in note for _, _, note in card)
    assert voucher_markers == (1 if has_boundary_split else 0)
    assert card_markers == (1 if has_boundary_split else 0)


@given(
    item_specs=st.lists(
        st.tuples(
            st.integers(min_value=-500, max_value=20_000),
            st.sampled_from(["packaged", "loose_weight"]),
            st.integers(min_value=1, max_value=4),
        ),
        min_size=1,
        max_size=10,
    ),
    payment_mode=st.sampled_from(["single", "split_vouchers"]),
    voucher_count=st.integers(min_value=0, max_value=5),
    voucher_unit_cents=st.integers(min_value=100, max_value=1_000),
    discount_cents=st.integers(min_value=0, max_value=5_000),
    data=st.data(),
)
@settings(max_examples=200)
def test_receipt_payment_parts_conservation_and_order_invariance(
    item_specs: list[tuple[int, str, int]],
    payment_mode: str,
    voucher_count: int,
    voucher_unit_cents: int,
    discount_cents: int,
    data: st.DataObject,
) -> None:
    items = [
        _make_item(
            idx + 1,
            cents,
            sale_mode=mode,
            quantity=float(qty),
            unit="g" if mode == "loose_weight" else "pcs",
        )
        for idx, (cents, mode, qty) in enumerate(item_specs)
    ]
    positive_items = [i for i in items if i.line_total > 0]
    assume(len(positive_items) >= 1)

    unit_count = sum(1 if i.sale_mode == "loose_weight" else max(1, int(round(i.quantity))) for i in positive_items)
    raw_sum_cents = sum(round(i.line_total * 100) for i in positive_items)
    total_cents = max(unit_count, raw_sum_cents - discount_cents)
    assume(total_cents >= unit_count)

    voucher_unit_value = round(voucher_unit_cents / 100, 2)
    voucher_cents = voucher_count * to_cents(voucher_unit_value)

    receipt = Receipt(
        id=1,
        firefly_account_id=10,
        purchase_date=date(2026, 12, 1),
        total_amount=round(total_cents / 100, 2),
        payment_mode=payment_mode,
        voucher_count=voucher_count,
        voucher_unit_value=voucher_unit_value,
        items=items,
    )
    shuffled_specs = data.draw(st.permutations(list(enumerate(item_specs))))
    shuffled_items = [
        _make_item(
            idx + 1,
            cents,
            sale_mode=mode,
            quantity=float(qty),
            unit="g" if mode == "loose_weight" else "pcs",
        )
        for idx, (cents, mode, qty) in shuffled_specs
    ]
    receipt_shuffled = Receipt(
        id=1,
        firefly_account_id=10,
        purchase_date=date(2026, 12, 1),
        total_amount=round(total_cents / 100, 2),
        payment_mode=payment_mode,
        voucher_count=voucher_count,
        voucher_unit_value=voucher_unit_value,
        items=shuffled_items,
    )

    first, second = receipt_payment_parts(receipt)
    s_first, s_second = receipt_payment_parts(receipt_shuffled)

    # Order invariance
    assert [(i.id, c, n) for i, c, n in first] == [(i.id, c, n) for i, c, n in s_first]
    assert [(i.id, c, n) for i, c, n in second] == [(i.id, c, n) for i, c, n in s_second]

    # Exact cent conservation and exclusion of non-positive items
    all_parts = first + second
    assert sum(c for _, c, _ in all_parts) == total_cents
    assert all(i.line_total > 0 for i, _, _ in all_parts)
    if payment_mode == "split_vouchers" and total_cents > voucher_cents:
        assert sum(c for _, c, _ in first) == voucher_cents
        assert sum(c for _, c, _ in second) == total_cents - voucher_cents
    else:
        assert second == []

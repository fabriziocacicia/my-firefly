from collections import Counter, defaultdict
from dataclasses import replace
from datetime import date

from hypothesis import assume, given, settings, strategies as st

from app.models.receipt import Receipt, ReceiptItem
from app.services.receipt_refunds import _payment_slots
from app.services.receipt_refunds_core import (
    JournalLink,
    LegacyLineRecord,
    LegacyPriceObservation,
    MatchableLine,
    ObservedSplit,
    PartialRefundDecisionInput,
    PaymentPartEntry,
    PriceSignature,
    ReceiptContext,
    SlotCounts,
    compute_payment_slots,
    group_legacy_price_cohorts,
    is_cohort_interchangeable,
    match_candidate_splits,
    resolve_partial_refunds,
)
from app.services.vouchers import to_cents

_BASE_DATE = date(2026, 12, 1)
_ALT_DATE = date(2026, 12, 2)
_STORE_ID = 100
_OTHER_STORE_ID = 101
_REFUND_ID = 200
_OTHER_REFUND_ID = 201
_CARD_GROUP_ID = 500
_VOUCHER_GROUP_ID = 600
_OTHER_GROUP_ID = 700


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


def _line_shape(line: MatchableLine) -> tuple[int, float, float]:
    return (line.product_id, line.line_total, line.quantity)


def _cohort_key(
    account_id: int,
    day: date,
    notes: str | None,
    pricing: PriceSignature,
    *,
    by_pricing: bool,
) -> tuple:
    if by_pricing:
        return (account_id, day, notes, pricing.as_tuple())
    return (account_id, day, pricing.product_id)


# ---------------------------------------------------------------------------
# 1. compute_payment_slots & _payment_slots
# ---------------------------------------------------------------------------


@given(
    payment_mode=st.sampled_from(["single", "split_vouchers"]),
    tx_id=st.one_of(st.none(), st.integers(min_value=1, max_value=10)),
    voucher_tx_id=st.one_of(st.none(), st.integers(min_value=11, max_value=20)),
    first_part=st.lists(
        st.builds(
            PaymentPartEntry,
            receipt_item_id=st.one_of(st.none(), st.integers(min_value=1, max_value=8)),
            amount_cents=st.integers(min_value=1, max_value=5_000),
        ),
        max_size=12,
    ),
    rest_part=st.lists(
        st.builds(
            PaymentPartEntry,
            receipt_item_id=st.one_of(st.none(), st.integers(min_value=1, max_value=8)),
            amount_cents=st.integers(min_value=1, max_value=5_000),
        ),
        max_size=12,
    ),
    data=st.data(),
)
def test_compute_payment_slots_conservation_routing_and_order_invariance(
    payment_mode: str,
    tx_id: int | None,
    voucher_tx_id: int | None,
    first_part: list[PaymentPartEntry],
    rest_part: list[PaymentPartEntry],
    data: st.DataObject,
) -> None:
    slots, expected = compute_payment_slots(
        payment_mode, tx_id, voucher_tx_id, first_part, rest_part
    )

    first_valid = [e for e in first_part if e.receipt_item_id is not None]
    rest_valid = [e for e in rest_part if e.receipt_item_id is not None]
    all_valid = first_valid + rest_valid

    # Count and item-ID conservation
    assert sum(slots.values()) == sum(expected.values()) == len(all_valid)
    assert all(iid is not None for _, _, iid in slots)
    assert all(iid is not None for iid in expected)
    for iid, count in expected.items():
        assert count == sum(cnt for (_, _, i), cnt in slots.items() if i == iid)

    # Exact cent conservation
    assert sum(cents * cnt for (_, cents, _), cnt in slots.items()) == sum(
        e.amount_cents for e in all_valid
    )

    # Group routing
    if payment_mode == "single":
        assert all(group == tx_id for group, _, _ in slots)
    elif voucher_tx_id != tx_id:
        expected_first_cents = sum(e.amount_cents for e in first_valid)
        expected_rest_cents = sum(e.amount_cents for e in rest_valid)
        actual_first_cents = sum(
            cents * cnt for (group, cents, _), cnt in slots.items() if group == voucher_tx_id
        )
        actual_rest_cents = sum(
            cents * cnt for (group, cents, _), cnt in slots.items() if group == tx_id
        )
        assert actual_first_cents == expected_first_cents
        assert actual_rest_cents == expected_rest_cents

    # Permutation invariance on both input parts
    perm_first = list(data.draw(st.permutations(first_part)))
    perm_rest = list(data.draw(st.permutations(rest_part)))
    assert compute_payment_slots(
        payment_mode, tx_id, voucher_tx_id, perm_first, perm_rest
    ) == (slots, expected)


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
@settings(max_examples=150)
def test_payment_slots_receipt_conservation_and_order_invariance(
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

    unit_count = sum(
        1 if i.sale_mode == "loose_weight" else max(1, int(round(i.quantity)))
        for i in positive_items
    )
    raw_sum_cents = sum(round(i.line_total * 100) for i in positive_items)
    total_cents = max(unit_count, raw_sum_cents - discount_cents)
    assume(total_cents >= unit_count)

    voucher_unit_value = round(voucher_unit_cents / 100, 2)
    voucher_cents = voucher_count * to_cents(voucher_unit_value)

    receipt = Receipt(
        id=1,
        firefly_account_id=_STORE_ID,
        purchase_date=_BASE_DATE,
        total_amount=round(total_cents / 100, 2),
        payment_mode=payment_mode,
        voucher_count=voucher_count,
        voucher_unit_value=voucher_unit_value,
        firefly_transaction_id=_CARD_GROUP_ID,
        firefly_voucher_transaction_id=_VOUCHER_GROUP_ID,
        items=items,
    )
    shuffled_specs = list(data.draw(st.permutations(list(enumerate(item_specs)))))
    receipt_shuffled = Receipt(
        id=1,
        firefly_account_id=_STORE_ID,
        purchase_date=_BASE_DATE,
        total_amount=round(total_cents / 100, 2),
        payment_mode=payment_mode,
        voucher_count=voucher_count,
        voucher_unit_value=voucher_unit_value,
        firefly_transaction_id=_CARD_GROUP_ID,
        firefly_voucher_transaction_id=_VOUCHER_GROUP_ID,
        items=[
            _make_item(
                idx + 1,
                cents,
                sale_mode=mode,
                quantity=float(qty),
                unit="g" if mode == "loose_weight" else "pcs",
            )
            for idx, (cents, mode, qty) in shuffled_specs
        ],
    )

    slots, expected = _payment_slots(receipt)
    assert _payment_slots(receipt_shuffled) == (slots, expected)

    positive_ids = {i.id for i in positive_items if i.id is not None}
    assert set(expected) == positive_ids
    assert sum(cents * cnt for (_, cents, _), cnt in slots.items()) == total_cents

    card_cents = sum(
        cents * cnt for (group, cents, _), cnt in slots.items() if group == _CARD_GROUP_ID
    )
    voucher_group_cents = sum(
        cents * cnt for (group, cents, _), cnt in slots.items() if group == _VOUCHER_GROUP_ID
    )
    if payment_mode == "split_vouchers" and total_cents > voucher_cents:
        assert voucher_group_cents == voucher_cents
        assert card_cents == total_cents - voucher_cents
    elif payment_mode == "split_vouchers":
        assert voucher_group_cents == total_cents
        assert card_cents == 0
    else:
        assert voucher_group_cents == 0
        assert card_cents == total_cents


@given(
    scenario=st.one_of(
        st.tuples(
            st.just("no_positive"),
            st.lists(st.integers(min_value=-500, max_value=0), min_size=0, max_size=4),
        ),
        st.tuples(
            st.just("total_too_small"),
            st.integers(min_value=2, max_value=6),
        ),
    )
)
def test_payment_slots_unreconstructible_receipt_returns_empty(
    scenario: tuple[str, object],
) -> None:
    kind, payload = scenario
    if kind == "no_positive":
        non_pos = payload
        assert isinstance(non_pos, list)
        items = [_make_item(idx + 1, cents) for idx, cents in enumerate(non_pos)]
        total_amount = 1.0
    else:
        qty = payload
        assert isinstance(qty, int)
        items = [_make_item(1, qty * 100, sale_mode="packaged", quantity=float(qty))]
        total_amount = round((qty - 1) / 100, 2)

    receipt = Receipt(
        id=1,
        firefly_account_id=_STORE_ID,
        purchase_date=_BASE_DATE,
        total_amount=total_amount,
        payment_mode="single",
        firefly_transaction_id=_CARD_GROUP_ID,
        items=items,
    )
    assert _payment_slots(receipt) == (Counter(), Counter())


# ---------------------------------------------------------------------------
# 2. match_candidate_splits
# ---------------------------------------------------------------------------


@st.composite
def _matching_scenario(draw: st.DrawFn) -> tuple[
    ReceiptContext,
    dict[int, MatchableLine],
    list[ObservedSplit],
    dict[int, JournalLink],
    dict[int, int],
    SlotCounts,
    Counter[int],
]:
    receipt = ReceiptContext(
        firefly_account_id=_STORE_ID,
        purchase_date=_BASE_DATE,
        firefly_transaction_id=_CARD_GROUP_ID,
        firefly_voucher_transaction_id=draw(st.one_of(st.none(), st.just(_VOUCHER_GROUP_ID))),
    )
    stores = {_REFUND_ID: _STORE_ID, _OTHER_REFUND_ID: _OTHER_STORE_ID}
    product_names = {10: "milk", 20: "pasta", 30: "apple"}
    line_count = draw(st.integers(min_value=1, max_value=5))
    items: dict[int, MatchableLine] = {}
    slots: SlotCounts = Counter()
    possible_groups = [_CARD_GROUP_ID]
    if receipt.firefly_voucher_transaction_id is not None:
        possible_groups.append(receipt.firefly_voucher_transaction_id)

    for iid in range(1, line_count + 1):
        product_id = draw(st.sampled_from([10, 20, 30]))
        cents = draw(st.sampled_from([100, 250, 500]))
        qty = draw(st.sampled_from([1.0, 2.0]))
        has_name = draw(st.booleans())
        base_name = product_names[product_id]
        accepted = frozenset({base_name, f"{base_name} brand"}) if has_name else None
        items[iid] = MatchableLine(
            product_id=product_id,
            line_total=round(cents * qty / 100, 2),
            quantity=qty,
            accepted_names=accepted,
        )
        slot_entries = draw(st.integers(min_value=1, max_value=2))
        for _ in range(slot_entries):
            group = draw(st.sampled_from(possible_groups))
            slots[group, cents, iid] += 1

    expected: Counter[int] = Counter()
    for (_, _, iid), cnt in slots.items():
        expected[iid] += cnt

    split_count = draw(st.integers(min_value=0, max_value=8))
    splits: list[ObservedSplit] = []
    links: dict[int, JournalLink] = {}
    for offset in range(split_count):
        jid = 1000 + offset
        group = draw(st.sampled_from([*possible_groups, _OTHER_GROUP_ID]))
        cents = draw(st.sampled_from([100, 250, 500, 999]))
        tx_date = draw(st.sampled_from([_BASE_DATE, _ALT_DATE]))
        source = draw(st.sampled_from([None, 1, _REFUND_ID]))
        dest = draw(st.sampled_from([_STORE_ID, _OTHER_STORE_ID, _REFUND_ID, _OTHER_REFUND_ID, None]))
        desc = draw(st.sampled_from(["milk", " MILK ", "Pasta Brand", "apple", "unknown"]))
        linked_pid = draw(st.sampled_from([None, 10, 20, 30, 99]))
        splits.append(
            ObservedSplit(
                transaction_journal_id=jid,
                firefly_transaction_id=group,
                amount_cents=cents,
                tx_date=tx_date,
                firefly_source_account_id=source,
                firefly_expense_account_id=dest,
                description=desc,
                linked_product_id=linked_pid,
            )
        )
        if draw(st.booleans()):
            target_iid = draw(st.sampled_from([*items.keys(), 999]))
            link_group = draw(st.sampled_from([group, _OTHER_GROUP_ID]))
            links[jid] = JournalLink(
                transaction_journal_id=jid,
                receipt_item_id=target_iid,
                firefly_transaction_id=link_group,
                expected_line_journals=expected.get(target_iid),
            )

    return receipt, items, splits, links, stores, slots, expected


@given(scenario=_matching_scenario())
def test_candidate_matches_soundness_and_capacity_bounds(scenario) -> None:
    receipt, items, splits, links, stores, slots, expected = scenario
    matches = match_candidate_splits(receipt, items, splits, links, stores, slots, expected)

    assert set(matches) == {s.transaction_journal_id for s in splits}
    assert all(cands <= set(items) for cands in matches.values())

    shapes = {iid: _line_shape(item) for iid, item in items.items()}
    remaining_capacity: Counter[tuple[int | None, int, tuple[int, float, float]]] = Counter()
    for (group, cents, iid), count in slots.items():
        remaining_capacity[group, cents, shapes[iid]] += count
    used = Counter(
        link.receipt_item_id
        for link in links.values()
        if link.receipt_item_id in items
        and link.firefly_transaction_id
        in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id)
    )
    for split in splits:
        link = links.get(split.transaction_journal_id)
        if (
            link is not None
            and link.receipt_item_id in items
            and link.firefly_transaction_id == split.firefly_transaction_id
        ):
            remaining_capacity[
                split.firefly_transaction_id, split.amount_cents, shapes[link.receipt_item_id]
            ] -= 1

    buckets: dict[tuple[int, int, frozenset[int]], list[int]] = defaultdict(list)
    for split in splits:
        jid = split.transaction_journal_id
        cands = matches[jid]
        if jid in links:
            link = links[jid]
            expected_cands = (
                {link.receipt_item_id}
                if link.receipt_item_id in items
                and link.firefly_transaction_id == split.firefly_transaction_id
                else set()
            )
            assert cands == expected_cands
            continue

        if not cands:
            continue

        assert split.tx_date == receipt.purchase_date
        assert split.firefly_source_account_id not in stores
        dest = split.firefly_expense_account_id
        assert dest == receipt.firefly_account_id or stores.get(dest) == receipt.firefly_account_id

        normalized_desc = split.description.strip().casefold()
        for iid in cands:
            item = items[iid]
            assert item.accepted_names is not None
            assert used[iid] < expected[iid]
            assert remaining_capacity[split.firefly_transaction_id, split.amount_cents, shapes[iid]] > 0
            assert (
                split.linked_product_id == item.product_id
                or normalized_desc in item.accepted_names
            )
        buckets[split.firefly_transaction_id, split.amount_cents, frozenset(cands)].append(jid)

    for (group, cents, ids), jids in buckets.items():
        total_cap = sum(remaining_capacity[group, cents, shape] for shape in {shapes[i] for i in ids})
        assert len(jids) <= total_cap


@given(
    num_targets=st.integers(min_value=1, max_value=3),
    cap_per_line=st.integers(min_value=1, max_value=2),
    delta=st.integers(min_value=-2, max_value=3),
)
def test_candidate_matches_competitor_overflow_clears_entire_bucket(
    num_targets: int,
    cap_per_line: int,
    delta: int,
) -> None:
    receipt = ReceiptContext(
        firefly_account_id=_STORE_ID,
        purchase_date=_BASE_DATE,
        firefly_transaction_id=_CARD_GROUP_ID,
        firefly_voucher_transaction_id=None,
    )
    items = {
        iid: MatchableLine(
            product_id=10,
            line_total=5.0,
            quantity=1.0,
            accepted_names=frozenset({"pasta"}),
        )
        for iid in range(1, num_targets + 1)
    }
    control_id = 99
    items[control_id] = MatchableLine(
        product_id=20,
        line_total=3.0,
        quantity=1.0,
        accepted_names=frozenset({"milk"}),
    )

    slots: SlotCounts = Counter()
    for iid in range(1, num_targets + 1):
        slots[_CARD_GROUP_ID, 500, iid] = cap_per_line
    slots[_CARD_GROUP_ID, 300, control_id] = 1
    expected = Counter({iid: cap_per_line for iid in range(1, num_targets + 1)})
    expected[control_id] = 1

    total_cap = num_targets * cap_per_line
    # Exercise strictly-below, exact-capacity, and overflow counts.
    competitor_count = max(1, total_cap + delta)
    target_splits = [
        ObservedSplit(
            transaction_journal_id=2000 + i,
            firefly_transaction_id=_CARD_GROUP_ID,
            amount_cents=500,
            tx_date=_BASE_DATE,
            firefly_source_account_id=1,
            firefly_expense_account_id=_STORE_ID,
            description=" Pasta ",
            linked_product_id=10,
        )
        for i in range(competitor_count)
    ]
    control_split = ObservedSplit(
        transaction_journal_id=3000,
        firefly_transaction_id=_CARD_GROUP_ID,
        amount_cents=300,
        tx_date=_BASE_DATE,
        firefly_source_account_id=1,
        firefly_expense_account_id=_STORE_ID,
        description="milk",
        linked_product_id=None,
    )

    matches = match_candidate_splits(
        receipt, items, [*target_splits, control_split], {}, {_REFUND_ID: _STORE_ID}, slots, expected
    )

    expected_target = set(range(1, num_targets + 1)) if competitor_count <= total_cap else set()
    for split in target_splits:
        assert matches[split.transaction_journal_id] == expected_target
    assert matches[control_split.transaction_journal_id] == {control_id}


@given(scenario=_matching_scenario(), data=st.data())
def test_candidate_matches_permutation_invariance(
    scenario, data: st.DataObject
) -> None:
    receipt, items, splits, links, stores, slots, expected = scenario
    baseline = match_candidate_splits(receipt, items, splits, links, stores, slots, expected)

    perm_items = dict(data.draw(st.permutations(list(items.items()))))
    perm_splits = list(data.draw(st.permutations(splits)))
    perm_links = dict(data.draw(st.permutations(list(links.items()))))
    perm_stores = dict(data.draw(st.permutations(list(stores.items()))))
    permuted = match_candidate_splits(
        receipt, perm_items, perm_splits, perm_links, perm_stores, slots, expected
    )
    assert permuted == baseline


# ---------------------------------------------------------------------------
# 3. resolve_partial_refunds
# ---------------------------------------------------------------------------


@st.composite
def _partial_refund_scenario(draw: st.DrawFn) -> tuple[
    dict[int, ObservedSplit],
    dict[int, JournalLink],
    SlotCounts,
    list[ObservedSplit],
    dict[int, PartialRefundDecisionInput],
]:
    line_count = draw(st.integers(min_value=1, max_value=4))
    slots: SlotCounts = Counter()
    observed: dict[int, ObservedSplit] = {}
    proven: dict[int, JournalLink] = {}
    refunds: list[ObservedSplit] = []
    decisions: dict[int, PartialRefundDecisionInput] = {}
    next_jid = 5000

    for iid in range(1, line_count + 1):
        is_multi_group = draw(st.booleans())
        line_group = draw(st.sampled_from([_CARD_GROUP_ID, _VOUCHER_GROUP_ID]))
        pushed_cents = draw(st.integers(min_value=100, max_value=1_500))
        expected_journals = draw(st.integers(min_value=1, max_value=2))

        if is_multi_group:
            other_group = _VOUCHER_GROUP_ID if line_group == _CARD_GROUP_ID else _CARD_GROUP_ID
            first_half = max(1, pushed_cents // 2)
            slots[line_group, first_half, iid] += 1
            slots[other_group, max(1, pushed_cents - first_half), iid] += 1
        else:
            slots[line_group, pushed_cents, iid] += 1

        # Proven kept split(s) for the line (optionally broken).
        link_count = expected_journals if draw(st.booleans()) else max(0, expected_journals - 1)
        kept_total = 0
        for _ in range(link_count):
            jid = next_jid
            next_jid += 1
            remaining_budget = max(1, pushed_cents - kept_total - 10)
            kept_cents = draw(st.integers(min_value=1, max_value=remaining_budget))
            kept_total += kept_cents
            split_missing = draw(st.sampled_from([False, False, False, True]))
            split_dest = draw(st.sampled_from([_STORE_ID, _STORE_ID, _STORE_ID, _REFUND_ID]))
            split_group = draw(st.sampled_from([line_group, line_group, _OTHER_GROUP_ID]))
            proven[jid] = JournalLink(
                transaction_journal_id=jid,
                receipt_item_id=iid,
                firefly_transaction_id=line_group,
                expected_line_journals=expected_journals,
            )
            if not split_missing:
                observed[jid] = ObservedSplit(
                    transaction_journal_id=jid,
                    firefly_transaction_id=split_group,
                    amount_cents=kept_cents,
                    tx_date=_BASE_DATE,
                    firefly_source_account_id=1,
                    firefly_expense_account_id=split_dest,
                    description="item",
                    linked_product_id=None,
                )

        # Optional restored decision split (now back at the store)
        if draw(st.booleans()):
            jid = next_jid
            next_jid += 1
            restored_cents = draw(st.integers(min_value=1, max_value=max(1, pushed_cents - kept_total)))
            observed[jid] = ObservedSplit(
                transaction_journal_id=jid,
                firefly_transaction_id=line_group,
                amount_cents=restored_cents,
                tx_date=_BASE_DATE,
                firefly_source_account_id=1,
                firefly_expense_account_id=_STORE_ID,
                description="restored",
                linked_product_id=None,
            )
            decisions[jid] = PartialRefundDecisionInput(
                transaction_journal_id=jid,
                firefly_transaction_id=line_group,
                kind="refund",
                receipt_item_id=iid,
                purchase_journal_id=None,
                basis=draw(st.sampled_from(["checkout", "net"])),
            )

        # Optional confirmed or invalid refund split(s)
        refund_count = draw(st.integers(min_value=0, max_value=2))
        for _ in range(refund_count):
            jid = next_jid
            next_jid += 1
            gap = max(1, pushed_cents - kept_total)
            refund_cents = draw(
                st.one_of(
                    st.just(gap),
                    st.integers(min_value=1, max_value=max(1, gap)),
                    st.integers(min_value=gap + 1, max_value=gap + 200),
                )
            )
            refund_group = draw(st.sampled_from([line_group, line_group, _OTHER_GROUP_ID]))
            split = ObservedSplit(
                transaction_journal_id=jid,
                firefly_transaction_id=refund_group,
                amount_cents=refund_cents,
                tx_date=_BASE_DATE,
                firefly_source_account_id=1,
                firefly_expense_account_id=_REFUND_ID,
                description="refund",
                linked_product_id=None,
            )
            observed[jid] = split
            refunds.append(split)

            if draw(st.booleans()):
                decisions[jid] = PartialRefundDecisionInput(
                    transaction_journal_id=jid,
                    firefly_transaction_id=draw(st.sampled_from([refund_group, _OTHER_GROUP_ID])),
                    kind=draw(st.sampled_from(["refund", "refund", "return", "none"])),
                    receipt_item_id=draw(st.sampled_from([iid, None, (iid % line_count) + 1, 999])),
                    purchase_journal_id=draw(st.sampled_from([None, None, 999])),
                    basis=draw(st.sampled_from(["checkout", "net", None])),
                )

    return observed, proven, slots, refunds, decisions


@given(scenario=_partial_refund_scenario())
def test_partial_refunds_conservation_and_soundness(scenario) -> None:
    observed, proven, slots, refunds, decisions = scenario
    result = resolve_partial_refunds(_STORE_ID, observed, proven, slots, refunds, decisions)

    # Independently derive pushed amounts, groups, kept amounts, and eligible lines.
    pushed: Counter[int] = Counter()
    groups: dict[int, set[int | None]] = defaultdict(set)
    for (group, cents, iid), count in slots.items():
        pushed[iid] += cents * count
        groups[iid].add(group)

    linked = Counter(link.receipt_item_id for link in proven.values())
    kept: Counter[int] = Counter()
    broken: set[int] = set()
    for jid, link in proven.items():
        split = observed.get(jid)
        if (
            split is not None
            and split.firefly_transaction_id == link.firefly_transaction_id
            and link.firefly_transaction_id in groups[link.receipt_item_id]
            and split.firefly_expense_account_id == _STORE_ID
            and linked[link.receipt_item_id] == link.expected_line_journals
        ):
            kept[link.receipt_item_id] += split.amount_cents
        else:
            broken.add(link.receipt_item_id)

    eligible_lines = {
        iid: next(iter(groups[iid]))
        for iid in kept
        if iid not in broken and len(groups[iid]) == 1
    }

    restored: Counter[int] = Counter()
    for jid, saved in decisions.items():
        split = observed.get(jid)
        iid = saved.receipt_item_id
        if (
            split is not None
            and jid not in proven
            and saved.kind == "refund"
            and saved.purchase_journal_id is None
            and iid is not None
            and iid in eligible_lines
            and saved.basis in ("checkout", "net")
            and saved.firefly_transaction_id == split.firefly_transaction_id
            and eligible_lines[iid] == split.firefly_transaction_id
            and split.firefly_expense_account_id == _STORE_ID
        ):
            restored[iid] += split.amount_cents

    refund_by_jid = {s.transaction_journal_id: s for s in refunds}
    refund_ids = set(refund_by_jid)

    # Multi-group and broken lines never appear anywhere in the result.
    assert set(result.line_deducted_cents) <= set(eligible_lines)
    assert set(result.line_net_cents) <= set(result.line_deducted_cents)
    for jid, (iid, basis) in result.line_partial_answers.items():
        assert iid in eligible_lines
        assert iid in result.line_deducted_cents
        assert jid not in proven
        assert jid in refund_ids
        assert basis in ("checkout", "net")
        saved = decisions[jid]
        assert saved.kind == "refund"
        assert saved.purchase_journal_id is None
        assert saved.receipt_item_id == iid
        assert saved.basis == basis
        assert saved.firefly_transaction_id == observed[jid].firefly_transaction_id
        assert eligible_lines[iid] == observed[jid].firefly_transaction_id

    # Exact cent conservation for confirmed deductions
    for iid, deducted in result.line_deducted_cents.items():
        expected_deducted = sum(
            observed[jid].amount_cents
            for jid, (ans_iid, _) in result.line_partial_answers.items()
            if ans_iid == iid
        )
        expected_net = sum(
            observed[jid].amount_cents
            for jid, (ans_iid, basis) in result.line_partial_answers.items()
            if ans_iid == iid and basis == "net"
        )
        assert deducted == expected_deducted
        assert result.line_net_cents.get(iid, 0) == expected_net
        assert 0 <= expected_net <= deducted
        assert kept[iid] + restored[iid] + deducted <= pushed[iid]

    # Exact cent conservation for pending refund claims
    claim_buckets: Counter[tuple[int, ...]] = Counter()
    for jid, iids in result.claims.items():
        assert jid in refund_ids
        assert jid not in result.line_partial_answers
        assert len(iids) >= 1
        assert iids == sorted(set(iids))
        claim_buckets[tuple(iids)] += 1
        split = refund_by_jid[jid]
        for iid in iids:
            assert iid in eligible_lines
            assert split.firefly_transaction_id == eligible_lines[iid]
            assert (
                kept[iid]
                + restored[iid]
                + result.line_deducted_cents.get(iid, 0)
                + split.amount_cents
                == pushed[iid]
            )

    # Anti-overflow bound: at most len(iids) refund splits claim the same candidate set.
    for bucket, count in claim_buckets.items():
        assert count <= len(bucket)


@given(
    kept_cents=st.integers(min_value=1, max_value=500),
    restored_cents=st.integers(min_value=1, max_value=500),
    net_cents=st.integers(min_value=1, max_value=500),
    checkout_cents=st.integers(min_value=1, max_value=500),
    pending_cents=st.integers(min_value=1, max_value=500),
    line_count=st.integers(min_value=1, max_value=3),
    extra_refunds=st.integers(min_value=0, max_value=2),
)
def test_partial_refunds_sequential_restored_overdeduction_and_overflow(
    kept_cents: int,
    restored_cents: int,
    net_cents: int,
    checkout_cents: int,
    pending_cents: int,
    line_count: int,
    extra_refunds: int,
) -> None:
    pushed_cents = kept_cents + restored_cents + net_cents + checkout_cents + pending_cents
    slots: SlotCounts = Counter({(_CARD_GROUP_ID, pushed_cents, 1): 1})
    kept_split = ObservedSplit(1, _CARD_GROUP_ID, kept_cents, _BASE_DATE, 1, _STORE_ID, "k", None)
    restored_split = ObservedSplit(2, _CARD_GROUP_ID, restored_cents, _BASE_DATE, 1, _STORE_ID, "r", None)
    net_split = ObservedSplit(3, _CARD_GROUP_ID, net_cents, _BASE_DATE, 1, _REFUND_ID, "n", None)
    checkout_split = ObservedSplit(4, _CARD_GROUP_ID, checkout_cents, _BASE_DATE, 1, _REFUND_ID, "c", None)
    pending_split = ObservedSplit(5, _CARD_GROUP_ID, pending_cents, _BASE_DATE, 1, _REFUND_ID, "p", None)

    observed = {s.transaction_journal_id: s for s in (kept_split, restored_split, net_split, checkout_split, pending_split)}
    proven = {1: JournalLink(1, 1, _CARD_GROUP_ID, 1)}
    decisions = {
        2: PartialRefundDecisionInput(2, _CARD_GROUP_ID, "refund", receipt_item_id=1, basis="checkout"),
        3: PartialRefundDecisionInput(3, _CARD_GROUP_ID, "refund", receipt_item_id=1, basis="net"),
        4: PartialRefundDecisionInput(4, _CARD_GROUP_ID, "refund", receipt_item_id=1, basis="checkout"),
    }
    res = resolve_partial_refunds(_STORE_ID, observed, proven, slots, [net_split, checkout_split, pending_split], decisions)
    assert res.line_deducted_cents == {1: net_cents + checkout_cents}
    assert res.line_net_cents == {1: net_cents}
    assert res.claims == {5: [1]}

    # Exact-budget confirmation keeps all deductions (guards <= vs < boundary).
    exact_dec = {
        **decisions,
        5: PartialRefundDecisionInput(5, _CARD_GROUP_ID, "refund", receipt_item_id=1, basis="checkout"),
    }
    exact_res = resolve_partial_refunds(
        _STORE_ID, observed, proven, slots, [net_split, checkout_split, pending_split], exact_dec
    )
    assert exact_res.line_deducted_cents == {1: net_cents + checkout_cents + pending_cents}
    assert exact_res.line_net_cents == {1: net_cents}
    assert exact_res.claims == {}

    # Adding an over-budget confirmed refund rejects ALL deductions for that line.
    over_split = ObservedSplit(6, _CARD_GROUP_ID, pending_cents + 1, _BASE_DATE, 1, _REFUND_ID, "o", None)
    over_obs = {**observed, 6: over_split}
    over_dec = {
        **decisions,
        6: PartialRefundDecisionInput(6, _CARD_GROUP_ID, "refund", receipt_item_id=1, basis="checkout"),
    }
    over_res = resolve_partial_refunds(
        _STORE_ID, over_obs, proven, slots, [net_split, checkout_split, pending_split, over_split], over_dec
    )
    assert 1 not in over_res.line_deducted_cents
    assert over_res.line_partial_answers == {}

    # Competitor overflow across m identical-gap lines with k pending refunds.
    gap = 200
    multi_slots: SlotCounts = Counter()
    multi_obs: dict[int, ObservedSplit] = {}
    multi_proven: dict[int, JournalLink] = {}
    for iid in range(1, line_count + 1):
        multi_slots[_CARD_GROUP_ID, 500, iid] = 1
        multi_obs[100 + iid] = ObservedSplit(100 + iid, _CARD_GROUP_ID, 500 - gap, _BASE_DATE, 1, _STORE_ID, "k", None)
        multi_proven[100 + iid] = JournalLink(100 + iid, iid, _CARD_GROUP_ID, 1)

    refund_count = line_count + extra_refunds
    multi_refunds = [
        ObservedSplit(200 + idx, _CARD_GROUP_ID, gap, _BASE_DATE, 1, _REFUND_ID, "p", None)
        for idx in range(refund_count)
    ]
    for s in multi_refunds:
        multi_obs[s.transaction_journal_id] = s
    multi_res = resolve_partial_refunds(_STORE_ID, multi_obs, multi_proven, multi_slots, multi_refunds, {})
    if extra_refunds == 0:
        assert multi_res.claims == {s.transaction_journal_id: list(range(1, line_count + 1)) for s in multi_refunds}
    else:
        assert multi_res.claims == {}


@given(scenario=_partial_refund_scenario(), data=st.data())
def test_partial_refunds_permutation_invariance(scenario, data: st.DataObject) -> None:
    observed, proven, slots, refunds, decisions = scenario
    baseline = resolve_partial_refunds(_STORE_ID, observed, proven, slots, refunds, decisions)

    perm_observed = dict(data.draw(st.permutations(list(observed.items()))))
    perm_proven = dict(data.draw(st.permutations(list(proven.items()))))
    perm_refunds = list(data.draw(st.permutations(refunds)))
    perm_decisions = dict(data.draw(st.permutations(list(decisions.items()))))
    permuted = resolve_partial_refunds(
        _STORE_ID, perm_observed, perm_proven, slots, perm_refunds, perm_decisions
    )
    assert permuted == baseline


# ---------------------------------------------------------------------------
# 4. group_legacy_price_cohorts & is_cohort_interchangeable
# ---------------------------------------------------------------------------


@st.composite
def _legacy_cohort_inputs(
    draw: st.DrawFn,
) -> tuple[list[LegacyLineRecord], list[LegacyPriceObservation]]:
    price_sig_strategy = st.builds(
        PriceSignature,
        product_id=st.sampled_from([1, 2]),
        paid_price=st.sampled_from([1.0, 2.5, 5.0]),
        regular_price=st.sampled_from([None, 5.0]),
        is_discount=st.booleans(),
        quantity=st.sampled_from([1.0, 2.0]),
        unit=st.sampled_from(["pcs", "g"]),
        package_size=st.sampled_from([None, 1.0]),
    )
    line_count = draw(st.integers(min_value=0, max_value=10))
    lines = [
        LegacyLineRecord(
            line_id=100 + idx,
            receipt_id=draw(st.sampled_from([1, 2])),
            firefly_account_id=draw(st.sampled_from([_STORE_ID, _OTHER_STORE_ID])),
            purchase_date=draw(st.sampled_from([_BASE_DATE, _ALT_DATE])),
            notes=draw(st.sampled_from([None, "promo"])),
            pricing=draw(price_sig_strategy),
        )
        for idx in range(line_count)
    ]
    line_ids = [line.line_id for line in lines if line.line_id is not None]
    price_count = draw(st.integers(min_value=0, max_value=10))
    prices = [
        LegacyPriceObservation(
            price_id=500 + idx,
            receipt_item_id=draw(
                st.one_of(st.none(), st.sampled_from(line_ids)) if line_ids else st.none()
            ),
            firefly_account_id=draw(st.sampled_from([_STORE_ID, _OTHER_STORE_ID])),
            recorded_date=draw(st.sampled_from([_BASE_DATE, _ALT_DATE])),
            notes=draw(st.sampled_from([None, "promo"])),
            pricing=draw(price_sig_strategy),
            normalized_unit_price=draw(st.sampled_from([1.0, 2.0])),
            verification_status=draw(st.sampled_from(["verified", "needs_review"])),
        )
        for idx in range(price_count)
    ]
    return lines, prices


@given(inputs=_legacy_cohort_inputs(), by_pricing=st.booleans())
def test_legacy_price_cohorts_partition_conservation_and_exclusivity(
    inputs: tuple[list[LegacyLineRecord], list[LegacyPriceObservation]],
    by_pricing: bool,
) -> None:
    lines, prices = inputs
    priced, cohorts = group_legacy_price_cohorts(lines, prices, by_pricing=by_pricing)

    expected_priced = {p.receipt_item_id for p in prices if p.receipt_item_id is not None}
    assert priced == expected_priced

    # Distinct cohort keys, non-empty prices, sorted order, and linked-line exclusivity.
    cohort_keys = [c.key for c in cohorts]
    assert len(cohort_keys) == len(set(cohort_keys))
    cohort_map = {c.key: c for c in cohorts}

    seen_price_ids: Counter[int | None] = Counter()
    for cohort in cohorts:
        assert len(cohort.prices) >= 1
        assert list(cohort.lines) == sorted(
            cohort.lines, key=lambda line: (line.line_id is None, line.line_id or 0)
        )
        assert list(cohort.prices) == sorted(
            cohort.prices, key=lambda price: (price.price_id is None, price.price_id or 0)
        )
        for line in cohort.lines:
            assert line.line_id not in priced
            assert (
                _cohort_key(
                    line.firefly_account_id,
                    line.purchase_date,
                    line.notes,
                    line.pricing,
                    by_pricing=by_pricing,
                )
                == cohort.key
            )
        for price in cohort.prices:
            assert price.receipt_item_id is None
            assert (
                _cohort_key(
                    price.firefly_account_id,
                    price.recorded_date,
                    price.notes,
                    price.pricing,
                    by_pricing=by_pricing,
                )
                == cohort.key
            )
            seen_price_ids[price.price_id] += 1

    # Unlinked price multiset conservation
    expected_unlinked_ids = Counter(p.price_id for p in prices if p.receipt_item_id is None)
    assert seen_price_ids == expected_unlinked_ids

    # Every unpriced line matching an emitted cohort key appears in that cohort.
    for line in lines:
        if line.line_id in priced:
            continue
        key = _cohort_key(
            line.firefly_account_id,
            line.purchase_date,
            line.notes,
            line.pricing,
            by_pricing=by_pricing,
        )
        if key in cohort_map:
            assert line in cohort_map[key].lines


@given(
    count=st.integers(min_value=1, max_value=4),
    receipt_id=st.integers(min_value=1, max_value=50),
    norm_unit=st.one_of(st.none(), st.floats(min_value=0.01, max_value=100.0, allow_nan=False, allow_infinity=False)),
    norm_reg=st.one_of(st.none(), st.floats(min_value=0.01, max_value=100.0, allow_nan=False, allow_infinity=False)),
    verification_status=st.sampled_from(["verified", "needs_review", "missing"]),
    discount_type=st.sampled_from([None, "percentage", "3x2"]),
    discount_note=st.sampled_from([None, "promo"]),
    tx_id=st.one_of(st.none(), st.integers(min_value=1, max_value=100)),
    journal_id=st.one_of(st.none(), st.integers(min_value=1, max_value=100)),
    merge_group_id=st.one_of(st.none(), st.integers(min_value=1, max_value=100)),
    merged_into_group_id=st.one_of(st.none(), st.integers(min_value=1, max_value=100)),
)
def test_legacy_price_cohort_interchangeable_sensitive_to_every_field(
    count: int,
    receipt_id: int,
    norm_unit: float | None,
    norm_reg: float | None,
    verification_status: str,
    discount_type: str | None,
    discount_note: str | None,
    tx_id: int | None,
    journal_id: int | None,
    merge_group_id: int | None,
    merged_into_group_id: int | None,
) -> None:
    assert is_cohort_interchangeable([], []) is False

    pricing = PriceSignature(1, 5.0, 5.0, False, 1.0, "pcs", 1.0)
    lines = [
        LegacyLineRecord(100 + i, receipt_id, _STORE_ID, _BASE_DATE, None, pricing)
        for i in range(count)
    ]
    base_price = LegacyPriceObservation(
        price_id=500,
        receipt_item_id=None,
        firefly_account_id=_STORE_ID,
        recorded_date=_BASE_DATE,
        notes=None,
        pricing=pricing,
        normalized_unit_price=norm_unit,
        normalized_regular_price=norm_reg,
        verification_status=verification_status,
        discount_type=discount_type,
        discount_note=discount_note,
        firefly_transaction_id=tx_id,
        transaction_journal_id=journal_id,
        merge_group_id=merge_group_id,
        merged_into_group_id=merged_into_group_id,
    )
    prices = [replace(base_price, price_id=500 + i) for i in range(count)]

    _, cohorts = group_legacy_price_cohorts(lines, prices, by_pricing=True)
    assert len(cohorts) == 1
    assert cohorts[0].interchangeable is True

    # Cardinality mismatch (missing line or extra price) is never interchangeable.
    _, extra_price_cohorts = group_legacy_price_cohorts(
        lines, [*prices, replace(base_price, price_id=900)], by_pricing=True
    )
    assert extra_price_cohorts[0].interchangeable is False
    if count >= 2:
        _, missing_line_cohorts = group_legacy_price_cohorts(lines[:-1], prices, by_pricing=True)
        assert missing_line_cohorts[0].interchangeable is False

        # Splitting lines across receipts breaks interchangeability.
        split_lines = [*lines[:-1], replace(lines[-1], receipt_id=receipt_id + 1)]
        _, split_cohorts = group_legacy_price_cohorts(split_lines, prices, by_pricing=True)
        assert split_cohorts[0].interchangeable is False

        # Differing in ANY single one of the 9 measurement fields breaks interchangeability.
        field_mutations = {
            "normalized_unit_price": (norm_unit or 0.0) + 1.0,
            "normalized_regular_price": (norm_reg or 0.0) + 1.0,
            "verification_status": "verified" if verification_status != "verified" else "missing",
            "discount_type": "coupon" if discount_type != "coupon" else "markdown",
            "discount_note": "other" if discount_note != "other" else "alt",
            "firefly_transaction_id": (tx_id or 0) + 1,
            "transaction_journal_id": (journal_id or 0) + 1,
            "merge_group_id": (merge_group_id or 0) + 1,
            "merged_into_group_id": (merged_into_group_id or 0) + 1,
        }
        for field_name, mutated_value in field_mutations.items():
            mutated_prices = [
                *prices[:-1],
                replace(prices[-1], **{field_name: mutated_value}),
            ]
            _, mutated_cohorts = group_legacy_price_cohorts(lines, mutated_prices, by_pricing=True)
            assert mutated_cohorts[0].interchangeable is False, (
                f"Expected differing {field_name} to reject interchangeability"
            )


@given(inputs=_legacy_cohort_inputs(), by_pricing=st.booleans(), data=st.data())
def test_legacy_price_cohorts_permutation_invariance(
    inputs: tuple[list[LegacyLineRecord], list[LegacyPriceObservation]],
    by_pricing: bool,
    data: st.DataObject,
) -> None:
    lines, prices = inputs
    baseline = group_legacy_price_cohorts(lines, prices, by_pricing=by_pricing)

    perm_lines = list(data.draw(st.permutations(lines)))
    perm_prices = list(data.draw(st.permutations(prices)))
    permuted = group_legacy_price_cohorts(perm_lines, perm_prices, by_pricing=by_pricing)
    assert permuted == baseline

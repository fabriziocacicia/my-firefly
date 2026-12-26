from dataclasses import dataclass
from datetime import date

from hypothesis import given, strategies as st

from app.models.price import PriceRecord
from app.services.receipt_refunds import ReceiptRefunds
from app.services.refund_account_proposals import (
    _Evidence,
    _rank_evidence,
    _rank_name_matches,
    _words,
)
from app.services.refund_eligibility import refund_adjusted_price


@dataclass
class _FakeAccount:
    id: int
    name: str
    active: bool = True


@dataclass
class _FakeStore:
    id: int
    name: str
    company_name: str | None = None
    active: bool = True


@given(text=st.text(max_size=60))
def test_words_tokens_are_non_empty_casefolded_and_clean(text: str) -> None:
    tokens = _words(text)
    assert all(
        tok != "" and tok == tok.casefold() and "_" not in tok and not any(c.isspace() for c in tok)
        for tok in tokens
    )


@given(
    target_words=st.lists(
        st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789", min_size=1, max_size=8),
        min_size=0,
        max_size=4,
    ),
    store_specs=st.lists(
        st.tuples(
            st.text(alphabet="abcdefghijklmnopqrstuvwxyz -", min_size=1, max_size=18),
            st.one_of(
                st.none(),
                st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", min_size=1, max_size=12),
            ),
            st.integers(min_value=0, max_value=100),
        ),
        min_size=0,
        max_size=10,
    ),
    data=st.data(),
)
def test_rank_name_matches_eligibility_ordering_and_permutation_invariance(
    target_words: list[str],
    store_specs: list[tuple[str, str | None, int]],
    data: st.DataObject,
) -> None:
    liability_name = " ".join(["Refund", *target_words])
    liability = _FakeAccount(id=999, name=liability_name)

    items = [
        (idx + 1, _FakeStore(id=idx + 1, name=name, company_name=chain))
        for idx, (name, chain, _) in enumerate(store_specs)
    ]
    purchase_counts = {idx + 1: count for idx, (_, _, count) in enumerate(store_specs)}
    eligible = dict(items)
    permuted = dict(data.draw(st.permutations(items)))

    ranked = _rank_name_matches(liability, eligible, purchase_counts)
    ranked_perm = _rank_name_matches(liability, permuted, purchase_counts)

    assert ranked == ranked_perm
    if not target_words:
        assert ranked == []
        return

    assert all(c.basis == "name" for c in ranked)
    assert all(c.evidence_count == 0 and c.latest_evidence_date is None for c in ranked)
    assert all(c.store_account_id in eligible for c in ranked)

    target_set = {w.casefold() for w in target_words}

    def _sort_key(store_id: int) -> tuple[int, int, str, int]:
        store = eligible[store_id]
        sw = set(_words(store.name))
        if target_set == sw:
            tier = 0
        elif target_set.issubset(sw):
            tier = 1
        else:
            tier = 2
        return (tier, -purchase_counts[store_id], store.name.casefold(), store_id)

    keys = [_sort_key(c.store_account_id) for c in ranked]
    assert keys == sorted(keys)


@given(
    evidence_specs=st.lists(
        st.tuples(
            st.integers(min_value=1, max_value=12),
            st.booleans(),
            st.lists(
                st.tuples(
                    st.integers(min_value=1, max_value=20),
                    st.dates(min_value=date(2020, 1, 1), max_value=date(2026, 12, 31)),
                ),
                min_size=1,
                max_size=5,
            ),
            st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=1, max_size=10),
        ),
        unique_by=lambda x: x[0],
        max_size=10,
    ),
    data=st.data(),
)
def test_rank_evidence_eligibility_ordering_and_permutation_invariance(
    evidence_specs: list[tuple[int, bool, list[tuple[int, date]], str]],
    data: st.DataObject,
) -> None:
    evidence_by_store: dict[int, _Evidence] = {}
    eligible_stores: dict[int, _FakeStore] = {}
    for store_id, is_eligible, groups, name in evidence_specs:
        ev = _Evidence()
        for gid, day in groups:
            ev.add(gid, day)
        evidence_by_store[store_id] = ev
        if is_eligible:
            eligible_stores[store_id] = _FakeStore(id=store_id, name=name)

    ranked = _rank_evidence(evidence_by_store, eligible_stores)
    perm_items = list(data.draw(st.permutations(list(evidence_by_store.items()))))
    ranked_perm = _rank_evidence(dict(perm_items), eligible_stores)

    assert ranked == ranked_perm
    assert all(c.basis == "evidence" and c.store_account_id in eligible_stores for c in ranked)

    keys = [
        (
            -c.evidence_count,
            -c.latest_evidence_date.toordinal(),
            eligible_stores[c.store_account_id].name.casefold(),
            c.store_account_id,
        )
        for c in ranked
    ]
    assert keys == sorted(keys)


@given(
    source_type=st.sampled_from(["receipt", "firefly_sync", "manual"]),
    paid_price=st.one_of(
        st.floats(min_value=-10.0, max_value=0.0, allow_nan=False, allow_infinity=False),
        st.floats(min_value=0.01, max_value=500.0, allow_nan=False, allow_infinity=False),
    ),
    regular_price=st.floats(min_value=0.0, max_value=500.0, allow_nan=False, allow_infinity=False),
    norm_unit=st.one_of(
        st.none(),
        st.floats(min_value=0.01, max_value=500.0, allow_nan=False, allow_infinity=False),
    ),
    norm_reg=st.one_of(
        st.none(),
        st.floats(min_value=0.01, max_value=500.0, allow_nan=False, allow_infinity=False),
    ),
    is_discount=st.booleans(),
    adjusted_cents=st.one_of(st.none(), st.integers(min_value=0, max_value=50_000)),
)
def test_refund_adjusted_price_invariants_and_immutability(
    source_type: str,
    paid_price: float,
    regular_price: float,
    norm_unit: float | None,
    norm_reg: float | None,
    is_discount: bool,
    adjusted_cents: int | None,
) -> None:
    record = PriceRecord(
        id=1,
        product_id=2,
        firefly_account_id=3,
        recorded_date=date(2026, 12, 1),
        regular_price=regular_price,
        paid_price=paid_price,
        is_discount=is_discount,
        normalized_unit_price=norm_unit,
        normalized_regular_price=norm_reg,
        source_type=source_type,
        receipt_item_id=10,
        transaction_journal_id=20,
    )
    snapshot = (
        record.paid_price,
        record.regular_price,
        record.normalized_unit_price,
        record.normalized_regular_price,
    )

    adjusted_paid = round(adjusted_cents / 100, 2) if adjusted_cents is not None else None
    receipts = ReceiptRefunds(
        line_paid_prices={10: adjusted_paid} if (source_type == "receipt" and adjusted_paid is not None) else {},
        purchase_paid_cents={20: adjusted_cents} if (source_type == "firefly_sync" and adjusted_cents is not None) else {},
    )

    result = refund_adjusted_price(record, receipts)

    # Original record is never mutated
    assert (
        record.paid_price,
        record.regular_price,
        record.normalized_unit_price,
        record.normalized_regular_price,
    ) == snapshot

    if source_type == "manual" or adjusted_cents is None or paid_price <= 0:
        assert (
            result.paid_price,
            result.regular_price,
            result.normalized_unit_price,
            result.normalized_regular_price,
        ) == snapshot
        return

    assert result.paid_price == adjusted_paid
    if norm_unit is None:
        assert result.normalized_unit_price is None
    else:
        ratio = adjusted_paid / paid_price
        assert result.normalized_unit_price == round(norm_unit * ratio, 3)

    if is_discount:
        assert result.regular_price == regular_price
        assert result.normalized_regular_price == norm_reg
    else:
        assert result.regular_price == adjusted_paid
        assert result.normalized_regular_price == result.normalized_unit_price

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date

type SlotCounts = Counter[tuple[int | None, int, int]]
type PricingKeyTuple = tuple[int, float, float | None, bool, float | None, str, float | None]
type CohortKey = tuple[int, date, str | None, PricingKeyTuple] | tuple[int, date, int]
type PriceMeasurementSignature = tuple[
    float | None,
    float | None,
    str,
    str | None,
    str | None,
    int | None,
    int | None,
    int | None,
    int | None,
]


@dataclass(frozen=True)
class PaymentPartEntry:
    receipt_item_id: int | None
    amount_cents: int


def compute_payment_slots(
    payment_mode: str,
    firefly_transaction_id: int | None,
    firefly_voucher_transaction_id: int | None,
    first_part: Sequence[PaymentPartEntry],
    rest_part: Sequence[PaymentPartEntry],
) -> tuple[SlotCounts, Counter[int]]:
    """Aggregate planned payment split entries into (slots, expected_counts) by group and cent amount."""
    first_group = (
        firefly_voucher_transaction_id
        if payment_mode == "split_vouchers"
        else firefly_transaction_id
    )
    expected: Counter[int] = Counter()
    slots: SlotCounts = Counter()
    for group, part in ((first_group, first_part), (firefly_transaction_id, rest_part)):
        for entry in part:
            if entry.receipt_item_id is not None:
                slots[group, entry.amount_cents, entry.receipt_item_id] += 1
                expected[entry.receipt_item_id] += 1
    return slots, expected


@dataclass(frozen=True)
class PriceSignature:
    product_id: int
    paid_price: float
    regular_price: float | None
    is_discount: bool
    quantity: float | None
    unit: str
    package_size: float | None

    def as_tuple(self) -> PricingKeyTuple:
        return (
            self.product_id,
            self.paid_price,
            self.regular_price,
            self.is_discount,
            self.quantity,
            self.unit,
            self.package_size,
        )


@dataclass(frozen=True)
class LegacyLineRecord:
    line_id: int | None
    receipt_id: int
    firefly_account_id: int
    purchase_date: date
    notes: str | None
    pricing: PriceSignature


@dataclass(frozen=True)
class LegacyPriceObservation:
    price_id: int | None
    receipt_item_id: int | None
    firefly_account_id: int
    recorded_date: date
    notes: str | None
    pricing: PriceSignature
    normalized_unit_price: float | None = None
    normalized_regular_price: float | None = None
    verification_status: str = "verified"
    discount_type: str | None = None
    discount_note: str | None = None
    firefly_transaction_id: int | None = None
    transaction_journal_id: int | None = None
    merge_group_id: int | None = None
    merged_into_group_id: int | None = None

    def measurement_signature(self) -> PriceMeasurementSignature:
        return (
            self.normalized_unit_price,
            self.normalized_regular_price,
            self.verification_status,
            self.discount_type,
            self.discount_note,
            self.firefly_transaction_id,
            self.transaction_journal_id,
            self.merge_group_id,
            self.merged_into_group_id,
        )


def is_cohort_interchangeable(
    line_receipt_ids: Sequence[int],
    price_measurements: Sequence[PriceMeasurementSignature],
) -> bool:
    """Return True when lines and prices match 1:1 on a single receipt with identical price measurements."""
    return (
        len(line_receipt_ids) == len(price_measurements)
        and len(set(line_receipt_ids)) == 1
        and len(set(price_measurements)) == 1
    )


@dataclass(frozen=True)
class PureLegacyPriceCohort:
    key: CohortKey
    lines: tuple[LegacyLineRecord, ...]
    prices: tuple[LegacyPriceObservation, ...]

    @property
    def interchangeable(self) -> bool:
        """Assumes a by_pricing=True cohort where notes and pricing already match across lines and prices."""
        return is_cohort_interchangeable(
            [line.receipt_id for line in self.lines],
            [price.measurement_signature() for price in self.prices],
        )


def _cohort_key(
    account_id: int,
    day: date,
    notes: str | None,
    pricing: PriceSignature,
    *,
    by_pricing: bool,
) -> CohortKey:
    if by_pricing:
        return (account_id, day, notes, pricing.as_tuple())
    return (account_id, day, pricing.product_id)


def group_legacy_price_cohorts(
    lines: Sequence[LegacyLineRecord],
    prices: Sequence[LegacyPriceObservation],
    *,
    by_pricing: bool = True,
) -> tuple[set[int], list[PureLegacyPriceCohort]]:
    """Group unpriced receipt lines and unlinked receipt prices by store, day, and pricing or product."""
    sorted_lines = sorted(lines, key=lambda line: (line.line_id is None, line.line_id or 0))
    sorted_prices = sorted(prices, key=lambda price: (price.price_id is None, price.price_id or 0))

    by_key: dict[tuple, list[LegacyLineRecord]] = defaultdict(list)
    for line in sorted_lines:
        by_key[
            _cohort_key(
                line.firefly_account_id,
                line.purchase_date,
                line.notes,
                line.pricing,
                by_pricing=by_pricing,
            )
        ].append(line)

    priced: set[int] = set()
    unlinked: dict[tuple, list[LegacyPriceObservation]] = defaultdict(list)
    for price in sorted_prices:
        if price.receipt_item_id is not None:
            priced.add(price.receipt_item_id)
        else:
            unlinked[
                _cohort_key(
                    price.firefly_account_id,
                    price.recorded_date,
                    price.notes,
                    price.pricing,
                    by_pricing=by_pricing,
                )
            ].append(price)

    return priced, [
        PureLegacyPriceCohort(
            key=cohort_key,
            lines=tuple(line for line in by_key[cohort_key] if line.line_id not in priced),
            prices=tuple(records),
        )
        for cohort_key, records in unlinked.items()
    ]


@dataclass(frozen=True)
class ReceiptContext:
    firefly_account_id: int
    purchase_date: date
    firefly_transaction_id: int | None
    firefly_voucher_transaction_id: int | None


@dataclass(frozen=True)
class MatchableLine:
    product_id: int
    line_total: float
    quantity: float
    accepted_names: frozenset[str] | None


@dataclass(frozen=True)
class ObservedSplit:
    transaction_journal_id: int
    firefly_transaction_id: int
    amount_cents: int
    tx_date: date
    firefly_source_account_id: int | None
    firefly_expense_account_id: int | None
    description: str
    linked_product_id: int | None


@dataclass(frozen=True)
class JournalLink:
    transaction_journal_id: int
    receipt_item_id: int
    firefly_transaction_id: int
    expected_line_journals: int | None = None


@dataclass(frozen=True)
class PartialRefundDecisionInput:
    transaction_journal_id: int
    firefly_transaction_id: int
    kind: str
    receipt_item_id: int | None = None
    purchase_journal_id: int | None = None
    basis: str | None = None


@dataclass(frozen=True)
class PartialRefundResult:
    claims: dict[int, list[int]]
    line_partial_answers: dict[int, tuple[int, str | None]]
    line_deducted_cents: dict[int, int]
    line_net_cents: dict[int, int]


def match_candidate_splits(
    receipt: ReceiptContext,
    items: Mapping[int, MatchableLine],
    splits: Sequence[ObservedSplit],
    links: Mapping[int, JournalLink],
    stores: Mapping[int, int],
    slots: SlotCounts,
    expected: Counter[int],
) -> dict[int, set[int]]:
    """Map each observed split journal ID to its candidate receipt line IDs within slot capacity.

    Every receipt item ID appearing in `slots` must be present in `items`.
    """
    # Firefly receives the paid amount, not the regular price or discount flag.
    # Identical emitted units can exchange places across the voucher boundary.
    shapes = {i: (item.product_id, item.line_total, item.quantity) for i, item in items.items()}
    capacity: Counter[tuple[int | None, int, tuple[int, float, float]]] = Counter()
    for (group, cents, iid), count in slots.items():
        capacity[group, cents, shapes[iid]] += count
    used = Counter(
        p.receipt_item_id
        for p in links.values()
        if p.receipt_item_id in items
        and p.firefly_transaction_id in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id)
    )
    for split in splits:
        link = links.get(split.transaction_journal_id)
        if link and link.receipt_item_id in items and link.firefly_transaction_id == split.firefly_transaction_id:
            capacity[split.firefly_transaction_id, split.amount_cents, shapes[link.receipt_item_id]] -= 1

    matches: dict[int, set[int]] = {}
    for split in splits:
        jid, group = split.transaction_journal_id, split.firefly_transaction_id
        target = split.firefly_expense_account_id
        matches[jid] = set()
        if jid in links:
            link = links[jid]
            if link.receipt_item_id in items and link.firefly_transaction_id == group:
                matches[jid].add(link.receipt_item_id)
            continue
        if (
            split.tx_date != receipt.purchase_date
            or split.firefly_source_account_id in stores
            or (target != receipt.firefly_account_id and stores.get(target) != receipt.firefly_account_id)
        ):
            continue
        description = split.description.strip().casefold()
        for iid, item in items.items():
            if (
                capacity[group, split.amount_cents, shapes[iid]] <= 0
                or used[iid] >= expected[iid]
                or item.accepted_names is None
            ):
                continue
            if split.linked_product_id == item.product_id or description in item.accepted_names:
                matches[jid].add(iid)

    # More indistinguishable observed journals than available slots means at least
    # one may be a later Firefly addition. None is a proven original occurrence.
    competitors: dict[tuple[int, int, frozenset[int]], list[int]] = defaultdict(list)
    for split in splits:
        jid = split.transaction_journal_id
        if jid not in links and matches[jid]:
            competitors[split.firefly_transaction_id, split.amount_cents, frozenset(matches[jid])].append(jid)
    for (group, cents, ids), jids in competitors.items():
        if len(jids) > sum(capacity[group, cents, shape] for shape in {shapes[i] for i in ids}):
            for jid in jids:
                matches[jid] = set()
    return matches


def resolve_partial_refunds(
    store_account_id: int,
    observed: Mapping[int, ObservedSplit],
    proven: Mapping[int, JournalLink],
    slots: SlotCounts,
    refunds: Sequence[ObservedSplit],
    decisions: Mapping[int, PartialRefundDecisionInput],
) -> PartialRefundResult:
    """Resolve confirmed partial refunds and pending refund claims without mutating external state.

    Kept money is attributed only through proven journals: every journal pushed for the line must be
    linked and still go to the store. A line paid across the voucher and card transactions never qualifies.
    """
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
            split
            and split.firefly_transaction_id == link.firefly_transaction_id
            and link.firefly_transaction_id in groups[link.receipt_item_id]
            and split.firefly_expense_account_id == store_account_id
            and linked[link.receipt_item_id] == link.expected_line_journals
        ):
            kept[link.receipt_item_id] += split.amount_cents
        else:
            broken.add(link.receipt_item_id)
    missing = {
        iid: (next(iter(groups[iid])), pushed[iid] - cents)
        for iid, cents in kept.items()
        if iid not in broken and len(groups[iid]) == 1
    }
    confirmed: dict[int, PartialRefundDecisionInput] = {}
    totals: Counter[int] = Counter()
    refund_ids = {s.transaction_journal_id for s in refunds}
    for jid, saved in decisions.items():
        split = observed.get(jid)
        iid = saved.receipt_item_id
        if (
            split
            and jid not in proven
            and saved.kind == "refund"
            and saved.purchase_journal_id is None
            and iid is not None
            and iid in missing
            and saved.basis in ("checkout", "net")
            and saved.firefly_transaction_id == split.firefly_transaction_id
            and missing[iid][0] == split.firefly_transaction_id
        ):
            if split.firefly_expense_account_id == store_account_id:
                # The answer no longer deducts money, but still proves which line this restored split belongs to.
                group, cents = missing[iid]
                missing[iid] = (group, cents - split.amount_cents)
            elif jid in refund_ids:
                confirmed[jid] = saved
                totals[iid] += split.amount_cents
    line_partial_answers: dict[int, tuple[int, str | None]] = {}
    line_deducted_cents: dict[int, int] = {}
    line_net_cents: dict[int, int] = {}
    for jid, saved in confirmed.items():
        iid = saved.receipt_item_id
        if iid is not None and totals[iid] <= missing[iid][1]:
            line_partial_answers[jid] = (iid, saved.basis)
            line_deducted_cents[iid] = totals[iid]
            if saved.basis == "net":
                line_net_cents[iid] = line_net_cents.get(iid, 0) + observed[jid].amount_cents
    missing = {
        iid: (group, cents - line_deducted_cents.get(iid, 0))
        for iid, (group, cents) in missing.items()
    }
    claims = {
        s.transaction_journal_id: frozenset(
            i for i, gap in missing.items() if gap == (s.firefly_transaction_id, s.amount_cents)
        )
        for s in refunds
        if s.transaction_journal_id not in line_partial_answers
    }
    # More refunded splits completing the same lines than there are lines: none is proven.
    counts = Counter(claims.values())
    resolved_claims = {jid: sorted(ids) for jid, ids in claims.items() if ids and counts[ids] <= len(ids)}
    return PartialRefundResult(
        claims=resolved_claims,
        line_partial_answers=line_partial_answers,
        line_deducted_cents=line_deducted_cents,
        line_net_cents=line_net_cents,
    )

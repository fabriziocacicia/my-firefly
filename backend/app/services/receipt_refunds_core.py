from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

type SlotCounts = Counter[tuple[int | None, int, int]]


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

    def as_tuple(self) -> tuple:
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

    def measurement_signature(self) -> tuple:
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
    price_measurements: Sequence[tuple],
) -> bool:
    """Return True when lines and prices match 1:1 on a single receipt with identical price measurements."""
    return (
        len(line_receipt_ids) == len(price_measurements)
        and len(set(line_receipt_ids)) == 1
        and len(set(price_measurements)) == 1
    )


@dataclass(frozen=True)
class PureLegacyPriceCohort:
    key: tuple
    lines: tuple[LegacyLineRecord, ...]
    prices: tuple[LegacyPriceObservation, ...]

    @property
    def interchangeable(self) -> bool:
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
) -> tuple:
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

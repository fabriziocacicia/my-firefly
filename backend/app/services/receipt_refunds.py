from collections import Counter, defaultdict
from dataclasses import dataclass, field

from fastapi import HTTPException
from sqlalchemy import tuple_
from sqlalchemy.orm import selectinload
from sqlmodel import Session, col, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_backlog_schemas import RefundCandidate, RefundReviewCase
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord
from app.models.product import Product, format_firefly_description
from app.models.receipt import (
    PartialRefundDecision,
    Receipt,
    ReceiptItem,
    ReceiptItemJournal,
    RetiredReceiptPush,
)
from app.services.receipt_refunds_core import (
    LegacyLineRecord,
    LegacyPriceObservation,
    PaymentPartEntry,
    PriceSignature,
    SlotCounts,
    compute_payment_slots,
    group_legacy_price_cohorts,
    is_cohort_interchangeable,
)
from app.services.receipt_splits import receipt_payment_parts


@dataclass
class ReceiptRefunds:
    affected_lines: set[int] = field(default_factory=set)
    suspended_journals: set[int] = field(default_factory=set)
    duplicate_price_journals: set[int] = field(default_factory=set)
    legacy_price_ids: set[int] = field(default_factory=set)
    cases: list[RefundReviewCase] = field(default_factory=list)
    # journal -> {selectable line: expected number of payment splits}
    choices: dict[int, dict[int, int | None]] = field(default_factory=dict)
    saved_choices: dict[int, int] = field(default_factory=dict)
    # historical refunded journal awaiting an answer -> the purchase journals it may refund
    partial_choices: dict[int, set[int]] = field(default_factory=dict)
    # historical refunded journal -> its applied answer: (kind, purchase journal, basis)
    partial_answers: dict[int, tuple[str, int | None, str | None]] = field(default_factory=dict)
    # historical purchase journal with a confirmed refund -> its kept cents plus the checkout-basis refunds
    purchase_paid_cents: dict[int, int] = field(default_factory=dict)
    line_partial_choices: dict[int, set[int]] = field(default_factory=dict)
    line_partial_answers: dict[int, tuple[int, str | None]] = field(default_factory=dict)
    # Line -> complete set of currently returned units; only new journals need a decision.
    unit_returns: dict[int, set[int]] = field(default_factory=dict)
    confirmed_return_journals: set[int] = field(default_factory=set)
    line_deducted_cents: dict[int, int] = field(default_factory=dict)
    line_net_cents: dict[int, int] = field(default_factory=dict)
    line_paid_prices: dict[int, float] = field(default_factory=dict)


def _price_signature(item: ReceiptItem | PriceRecord) -> PriceSignature:
    return PriceSignature(
        product_id=item.product_id,
        paid_price=item.paid_price,
        regular_price=item.regular_price,
        is_discount=item.is_discount,
        quantity=item.quantity,
        unit=item.unit,
        package_size=item.package_size,
    )


def _to_legacy_line_record(item: ReceiptItem, receipt: Receipt) -> LegacyLineRecord:
    return LegacyLineRecord(
        line_id=item.id,
        receipt_id=item.receipt_id,
        firefly_account_id=receipt.firefly_account_id,
        purchase_date=receipt.purchase_date,
        notes=receipt.notes,
        pricing=_price_signature(item),
    )


def _to_legacy_price_observation(price: PriceRecord) -> LegacyPriceObservation:
    return LegacyPriceObservation(
        price_id=price.id,
        receipt_item_id=price.receipt_item_id,
        firefly_account_id=price.firefly_account_id,
        recorded_date=price.recorded_date,
        notes=price.notes,
        pricing=_price_signature(price),
        normalized_unit_price=price.normalized_unit_price,
        normalized_regular_price=price.normalized_regular_price,
        verification_status=price.verification_status,
        discount_type=price.discount_type,
        discount_note=price.discount_note,
        firefly_transaction_id=price.firefly_transaction_id,
        transaction_journal_id=price.transaction_journal_id,
        merge_group_id=price.merge_group_id,
        merged_into_group_id=price.merged_into_group_id,
    )


@dataclass
class LegacyPriceCohort:
    """Unpriced lines and unlinked receipt prices sharing store, day and either notes and pricing or product."""
    key: tuple
    lines: list[ReceiptItem]
    prices: list[PriceRecord]

    @property
    def interchangeable(self) -> bool:
        # A receipt scoped cohort can contain two identical EUR 5 prices. For reporting
        # they are interchangeable only when *all* price measurements are identical.
        return is_cohort_interchangeable(
            [i.receipt_id for i in self.lines],
            [_to_legacy_price_observation(p).measurement_signature() for p in self.prices],
        )


def legacy_price_cohorts(session: Session, candidates: set[int]) -> tuple[set[int], list[LegacyPriceCohort]]:
    """Return the lines owning a linked receipt price and the legacy cohorts the candidates share."""
    scoped = select(ReceiptItem.product_id, Receipt.purchase_date, Receipt.firefly_account_id).join(
        Receipt, col(Receipt.id) == col(ReceiptItem.receipt_id)
    ).where(col(ReceiptItem.id).in_(candidates))
    return _legacy_price_cohorts(session, scoped)


def orphan_price_groups(session: Session) -> list[LegacyPriceCohort]:
    """Return the (store, day, product) groups with more unlinked prices than unpriced lines, possibly none.

    Reviewing a price may change its notes or pricing but never its store, day or product, so a
    corrected price must stay grouped with the line it came from.
    """
    scoped = select(PriceRecord.product_id, PriceRecord.recorded_date, PriceRecord.firefly_account_id).where(
        PriceRecord.source_type == "receipt", col(PriceRecord.receipt_item_id).is_(None),
    )
    groups = _legacy_price_cohorts(session, scoped, by_pricing=False)[1]
    return [group for group in groups if len(group.prices) > len(group.lines)]


def _legacy_price_cohorts(session: Session, scoped, by_pricing: bool = True) -> tuple[set[int], list[LegacyPriceCohort]]:
    """Group the lines and receipt prices of the (product, date, account) triples `scoped` selects."""
    line_rows = list(session.exec(select(ReceiptItem, Receipt).join(Receipt).where(
        tuple_(ReceiptItem.product_id, Receipt.purchase_date, Receipt.firefly_account_id).in_(scoped)
    )))
    price_rows = list(session.exec(select(PriceRecord).where(
        PriceRecord.source_type == "receipt",
        tuple_(PriceRecord.product_id, PriceRecord.recorded_date, PriceRecord.firefly_account_id).in_(scoped)
    ).order_by(col(PriceRecord.id))))

    items_by_id = {item.id: item for item, _ in line_rows if item.id is not None}
    prices_by_id = {price.id: price for price in price_rows if price.id is not None}
    priced, pure_cohorts = group_legacy_price_cohorts(
        [_to_legacy_line_record(item, receipt) for item, receipt in line_rows],
        [_to_legacy_price_observation(price) for price in price_rows],
        by_pricing=by_pricing,
    )
    return priced, [
        LegacyPriceCohort(
            cohort.key,
            [items_by_id[line.line_id] for line in cohort.lines if line.line_id in items_by_id],
            [prices_by_id[price.price_id] for price in cohort.prices if price.price_id in prices_by_id],
        )
        for cohort in pure_cohorts
    ]


def _legacy_prices(session: Session, state: ReceiptRefunds, candidates: set[int]) -> set[int]:
    """Account for indistinguishable observations by quantity, never by inventing a line FK."""
    priced, cohorts = legacy_price_cohorts(session, candidates)
    for cohort in cohorts:
        affected = [i for i in cohort.lines if i.id in state.affected_lines]
        if cohort.interchangeable:
            state.legacy_price_ids.update(p.id for p in cohort.prices[:len(affected)] if p.id is not None)
            priced.update(i.id for i in cohort.lines if i.id is not None)
        else:
            for item in affected:
                state.cases.append(RefundReviewCase(
                    kind="unmatched_price", receipt_id=item.receipt_id, receipt_item_id=item.id,
                    purchase_date=cohort.key[1], store_account_id=cohort.key[0], amount=item.paid_price,
                    journal_ids=[],
                    description="Legacy price ownership cannot be distinguished; original observations retained.",
                ))
    return priced


def _payment_slots(receipt: Receipt) -> tuple[SlotCounts, Counter[int]]:
    try:
        first, rest = receipt_payment_parts(receipt)
    except HTTPException as exc:
        if exc.status_code != 422:
            raise
        # An old receipt may have no reconstructible payment layout. Keep the
        # journal visible as unmatched rather than inferring a line from its name.
        first, rest = [], []
    return compute_payment_slots(
        payment_mode=receipt.payment_mode,
        firefly_transaction_id=receipt.firefly_transaction_id,
        firefly_voucher_transaction_id=receipt.firefly_voucher_transaction_id,
        first_part=[PaymentPartEntry(item.id, cents) for item, cents, _ in first],
        rest_part=[PaymentPartEntry(item.id, cents) for item, cents, _ in rest],
    )


def _candidate_matches(receipt: Receipt, items: dict[int, ReceiptItem], splits: list[FireflySyncedSplit],
                       links: dict[int, ReceiptItemJournal], stores: dict[int, int],
                       slots: SlotCounts, expected: Counter[int]) -> dict[int, set[int]]:
    # Firefly receives the paid amount, not the regular price or discount flag.
    # Identical emitted units can exchange places across the voucher boundary.
    shapes = {i: (item.product_id, item.line_total, item.quantity) for i, item in items.items()}
    capacity = Counter()
    for (group, cents, iid), count in slots.items():
        capacity[group, cents, shapes[iid]] += count
    used = Counter(p.receipt_item_id for p in links.values() if p.receipt_item_id in items
                   and p.firefly_transaction_id in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id))
    for split in splits:
        link = links.get(split.transaction_journal_id)
        if link and link.receipt_item_id in items and link.firefly_transaction_id == split.firefly_transaction_id:
            capacity[split.firefly_transaction_id, split.amount_cents, shapes[link.receipt_item_id]] -= 1

    names = {}
    for iid, item in items.items():
        if item.product:
            names[iid] = {item.product.name.strip().casefold(), format_firefly_description(item.product).casefold()}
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
        if (split.tx_date != receipt.purchase_date or split.firefly_source_account_id in stores
                or (target != receipt.firefly_account_id and stores.get(target) != receipt.firefly_account_id)):
            continue
        description = split.description.strip().casefold()
        for iid, item in items.items():
            if (capacity[group, split.amount_cents, shapes[iid]] <= 0 or used[iid] >= expected[iid]
                    or iid not in names):
                continue
            if split.linked_product_id == item.product_id or description in names[iid]:
                matches[jid].add(iid)

    # More indistinguishable observed journals than available slots means at least
    # one may be a later Firefly addition. None is a proven original occurrence.
    competitors = defaultdict(list)
    for split in splits:
        jid = split.transaction_journal_id
        if jid not in links and matches[jid]:
            competitors[split.firefly_transaction_id, split.amount_cents, frozenset(matches[jid])].append(jid)
    for (group, cents, ids), jids in competitors.items():
        if len(jids) > sum(capacity[group, cents, shape] for shape in {shapes[i] for i in ids}):
            for jid in jids:
                matches[jid] = set()
    return matches


def _partial_refunds(receipt: Receipt, observed: dict[int, FireflySyncedSplit], proven: dict[int, ReceiptItemJournal],
                     slots: SlotCounts, refunds: list[FireflySyncedSplit],
                     decisions: dict[int, PartialRefundDecision], state: ReceiptRefunds) -> dict[int, list[int]]:
    """Refunded split -> lines whose kept money, confirmed refunds and this split add up to the pushed amount.

    Kept money is attributed only through proven journals: every journal pushed for the line must be
    linked and still go to the store. A line paid across the voucher and card transactions never qualifies.
    """
    pushed, groups = Counter(), defaultdict(set)
    for (group, cents, iid), count in slots.items():
        pushed[iid] += cents * count
        groups[iid].add(group)
    linked = Counter(link.receipt_item_id for link in proven.values())
    kept, broken = Counter(), set()
    for jid, link in proven.items():
        split = observed.get(jid)
        if (split and split.firefly_transaction_id == link.firefly_transaction_id
                and link.firefly_transaction_id in groups[link.receipt_item_id]
                and split.firefly_expense_account_id == receipt.firefly_account_id
                and linked[link.receipt_item_id] == link.expected_line_journals):
            kept[link.receipt_item_id] += split.amount_cents
        else:
            broken.add(link.receipt_item_id)
    missing = {iid: (next(iter(groups[iid])), pushed[iid] - cents) for iid, cents in kept.items()
               if iid not in broken and len(groups[iid]) == 1}
    confirmed: dict[int, PartialRefundDecision] = {}
    totals: Counter[int] = Counter()
    refund_ids = {s.transaction_journal_id for s in refunds}
    for jid, saved in decisions.items():
        split = observed.get(jid)
        iid = saved.receipt_item_id
        if (split and jid not in proven and saved.kind == "refund" and saved.purchase_journal_id is None
                and iid is not None and iid in missing and saved.basis in ("checkout", "net")
                and saved.firefly_transaction_id == split.firefly_transaction_id
                and missing[iid][0] == split.firefly_transaction_id):
            if split.firefly_expense_account_id == receipt.firefly_account_id:
                # The answer no longer deducts money, but still proves which line this restored split belongs to.
                group, cents = missing[iid]
                missing[iid] = (group, cents - split.amount_cents)
            elif jid in refund_ids:
                confirmed[jid] = saved
                totals[iid] += split.amount_cents
    for jid, saved in confirmed.items():
        iid = saved.receipt_item_id
        if iid is not None and totals[iid] <= missing[iid][1]:
            state.line_partial_answers[jid] = (iid, saved.basis)
            state.line_deducted_cents[iid] = totals[iid]
            if saved.basis == "net":
                state.line_net_cents[iid] = state.line_net_cents.get(iid, 0) + observed[jid].amount_cents
    missing = {iid: (group, cents - state.line_deducted_cents.get(iid, 0))
               for iid, (group, cents) in missing.items()}
    claims = {s.transaction_journal_id: frozenset(i for i, gap in missing.items()
                                                  if gap == (s.firefly_transaction_id, s.amount_cents))
              for s in refunds if s.transaction_journal_id not in state.line_partial_answers}
    # More refunded splits completing the same lines than there are lines: none is proven.
    counts = Counter(claims.values())
    return {jid: sorted(ids) for jid, ids in claims.items() if ids and counts[ids] <= len(ids)}


def _has_unit_return_evidence(item: ReceiptItem, links: dict[int, ReceiptItemJournal], observed: dict[int, FireflySyncedSplit],
                              members: set[int], store: int, stores: dict[int, int], slots: SlotCounts) -> bool:
    """Every original unit is accounted for, unchanged except for its destination."""
    count = len(links)
    if item.sale_mode != "packaged" or count != item.quantity or not members < links.keys():
        return False
    amounts: SlotCounts = Counter()
    for jid, link in links.items():
        split = observed.get(jid)
        if (link.expected_line_journals != count or split is None or split.firefly_source_account_id in stores
                or split.firefly_transaction_id != link.firefly_transaction_id):
            return False
        destination = split.firefly_expense_account_id
        if destination is None or (destination != store and stores.get(destination) != store):
            return False
        amounts[split.firefly_transaction_id, split.amount_cents, link.receipt_item_id] += 1
    return all(n <= slots[key] for key, n in amounts.items())


def _receipt_candidate(item: ReceiptItem, product: Product, *, checkout: float | None = None,
                       net: float | None = None) -> RefundCandidate:
    return RefundCandidate(receipt_item_id=item.id, product_id=item.product_id, product_name=product.name,
                           quantity=item.quantity, line_total=item.line_total, regular_price=item.regular_price,
                           is_discount=item.is_discount, checkout_paid_price=checkout, net_paid_price=net)


def _match_receipt(
    state: ReceiptRefunds, receipt: Receipt, splits: list[FireflySyncedSplit],
    links: dict[int, ReceiptItemJournal], stores: dict[int, int], purchases: set[int],
    decisions: dict[int, PartialRefundDecision],
) -> dict[int, set[int]]:
    items = {i.id: i for i in receipt.items if i.id is not None}
    slots, expected = _payment_slots(receipt)
    matches = _candidate_matches(receipt, items, splits, links, stores, slots, expected)
    observed = {s.transaction_journal_id: s for s in splits}
    redirected = {s.transaction_journal_id: s for s in splits if s.firefly_expense_account_id in stores}
    proven = {j: p for j, p in links.items() if p.receipt_item_id in items
              and p.firefly_transaction_id in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id)}
    refunds = _partial_refunds(receipt, observed, proven, slots, [
        s for j, s in redirected.items() if not matches[j] and j not in links and j not in purchases
        and stores[s.firefly_expense_account_id] == receipt.firefly_account_id], decisions, state)
    for iid in items.keys() & state.line_deducted_cents.keys():
        state.line_paid_prices[iid] = round(items[iid].paid_price
                                           - state.line_net_cents.get(iid, 0) / 100 / items[iid].quantity, 4)
    # Lines whose every proven journal went to a refund account: a V1 full return.
    returned = {p.receipt_item_id for p in proven.values()} - {
        p.receipt_item_id for j, p in proven.items() if j not in redirected}
    for jid, split in redirected.items():
        ids = matches[jid]
        state.affected_lines.update(ids)
        if len(ids) == 1:
            if jid in proven and stores.get(split.firefly_expense_account_id) == receipt.firefly_account_id:
                state.saved_choices[jid] = proven[jid].receipt_item_id
            continue
        if jid in state.line_partial_answers:
            continue
        if jid in refunds:
            state.line_partial_choices[jid] = set(refunds[jid])
            state.affected_lines.update(refunds[jid])
            state.cases.append(RefundReviewCase(
                kind="partial_refund", journal_ids=[jid], store_account_id=receipt.firefly_account_id,
                purchase_date=receipt.purchase_date, receipt_id=receipt.id,
                firefly_transaction_id=split.firefly_transaction_id, description=split.description,
                amount=split.amount_cents / 100, candidates=[_receipt_candidate(
                    items[i], items[i].product, checkout=state.line_paid_prices.get(i, items[i].paid_price),
                    net=round(items[i].paid_price
                              - (state.line_net_cents.get(i, 0) + split.amount_cents) / 100 / items[i].quantity, 4),
                ) for i in refunds[jid] if items[i].product is not None],
            ))
            continue
        saved = decisions.get(jid)
        if (not ids and saved and saved.kind == "refund" and saved.receipt_item_id in returned
                and stores[split.firefly_expense_account_id] == receipt.firefly_account_id):
            # A refund answered for a line later returned in full is part of that return.
            continue
        candidates = []
        for i in sorted(ids):
            item = items[i]
            if item.product is not None:
                candidates.append(_receipt_candidate(item, item.product))
        state.cases.append(RefundReviewCase(
            kind="ambiguous_receipt" if ids else "unmatched_receipt", journal_ids=[jid],
            store_account_id=receipt.firefly_account_id, purchase_date=receipt.purchase_date,
            receipt_id=receipt.id, firefly_transaction_id=split.firefly_transaction_id,
            description=split.description, amount=split.amount_cents / 100, candidates=candidates,
        ))
        if ids:
            counts = {expected[iid] for iid in ids}
            state.choices[jid] = {iid: expected[iid] if len(counts) == 1 else None for iid in ids}
    line_links: dict[int, dict[int, ReceiptItemJournal]] = defaultdict(dict)
    for jid, link in proven.items():
        line_links[link.receipt_item_id][jid] = link
    for iid in items.keys() & state.affected_lines:
        members = {jid for jid in redirected if matches[jid] == {iid}}
        if not members:
            continue
        item = items[iid]
        if item.product is not None and _has_unit_return_evidence(
                item, line_links[iid], observed, members, receipt.firefly_account_id, stores, slots):
            cents = sum(redirected[j].amount_cents for j in members)
            state.unit_returns[iid] = members
            state.confirmed_return_journals.update(
                j for j in members if (saved := decisions.get(j)) is not None and saved.kind == "return"
                and saved.receipt_item_id == iid and saved.firefly_transaction_id == redirected[j].firefly_transaction_id
            )
            if members <= state.confirmed_return_journals:
                state.affected_lines.remove(iid)
                # Spending counts the line at its line total, so returned units leave at the same unit price.
                state.line_deducted_cents[iid] = round(round(item.line_total * 100) * len(members) / item.quantity)
            else:
                state.cases.append(RefundReviewCase(
                    kind="partial_return", journal_ids=sorted(members), store_account_id=receipt.firefly_account_id,
                    purchase_date=receipt.purchase_date, receipt_id=receipt.id, receipt_item_id=iid,
                    description=item.product.name, amount=cents / 100, candidates=[_receipt_candidate(item, item.product)],
                    returned_units=len(members), total_units=len(line_links[iid]),
                ))
            continue
        known_counts = {p.expected_line_journals for p in line_links[iid].values()}
        if not known_counts:
            known_counts.add(expected[iid])
        target_count = next(iter(known_counts)) if len(known_counts) == 1 else None
        if (len(members) != target_count or len({redirected[j].firefly_expense_account_id for j in members}) != 1
                or not line_links[iid].keys() <= members):
            state.cases.append(RefundReviewCase(
                kind="partial_receipt", journal_ids=sorted(members), store_account_id=receipt.firefly_account_id,
                purchase_date=receipt.purchase_date, receipt_id=receipt.id, receipt_item_id=iid,
                description=redirected[min(members)].description, amount=items[iid].line_total,
            ))
    state.suspended_journals.update(j for j, ids in matches.items() if ids and ids <= state.affected_lines)
    return matches


def _historical_partial_refunds(session: Session, state: ReceiptRefunds, stores: dict[int, int]) -> None:
    """Hold out the kept purchases next to an unlinked refunded split until the user says what it refunds.

    Without receipt amounts, a partial refund of a linked purchase looks exactly like the full
    return of a sibling that was never linked, so every candidate waits for the user.
    """
    refunded = session.exec(select(FireflySyncedSplit).where(
        col(FireflySyncedSplit.firefly_expense_account_id).in_(stores.keys()),
        col(FireflySyncedSplit.linked_product_id).is_(None),
        FireflySyncedSplit.is_ignored.is_(False),
    ).order_by(col(FireflySyncedSplit.transaction_journal_id))).all()
    gids = {split.firefly_transaction_id for split in refunded}
    if not gids:
        return
    owned = set(session.exec(select(RetiredReceiptPush.firefly_transaction_id).where(
        col(RetiredReceiptPush.firefly_transaction_id).in_(gids))))
    for column in (Receipt.firefly_transaction_id, Receipt.firefly_voucher_transaction_id):
        owned.update(session.exec(select(column).where(col(column).in_(gids))))
    kept = defaultdict(list)
    for split, product, price in session.exec(
        select(FireflySyncedSplit, Product, PriceRecord)
        .join(Product, col(Product.id) == col(FireflySyncedSplit.linked_product_id))
        .outerjoin(PriceRecord, col(PriceRecord.transaction_journal_id) == col(FireflySyncedSplit.transaction_journal_id))
        .where(col(FireflySyncedSplit.firefly_transaction_id).in_(gids - owned),
               FireflySyncedSplit.is_ignored.is_(False), col(FireflySyncedSplit.merge_group_id).is_(None))
        .order_by(col(FireflySyncedSplit.transaction_journal_id))
    ):
        kept[split.firefly_transaction_id, split.firefly_expense_account_id].append((split, product, price))
    decisions = {d.transaction_journal_id: d for d in session.exec(select(PartialRefundDecision).where(
        col(PartialRefundDecision.transaction_journal_id).in_([s.transaction_journal_id for s in refunded])))}
    pending = []
    # Other refunds that count at checkout in a purchase's offered prices: confirmed so, or unanswered
    # when that purchase is their only candidate.
    at_checkout: dict[int, dict[int, int]] = defaultdict(dict)
    for refund in refunded:
        store = stores[refund.firefly_expense_account_id]
        rows = kept.get((refund.firefly_transaction_id, store), [])
        if not rows:
            continue
        jid = refund.transaction_journal_id
        purchases = {split.transaction_journal_id for split, _, _ in rows}
        # A saved answer stops applying when its purchase is no longer a candidate; it is kept, not deleted.
        saved = decisions.get(jid)
        if saved and saved.firefly_transaction_id == refund.firefly_transaction_id and (
                saved.kind == "none" or (saved.kind == "refund" and saved.purchase_journal_id in purchases)):
            state.partial_answers[jid] = (saved.kind, saved.purchase_journal_id, saved.basis)
            if saved.kind == "refund":
                purchase = saved.purchase_journal_id
                kept_cents = next(s.amount_cents for s, _, _ in rows if s.transaction_journal_id == purchase)
                state.purchase_paid_cents.setdefault(purchase, kept_cents)
                if saved.basis == "checkout":
                    state.purchase_paid_cents[purchase] += refund.amount_cents
                    at_checkout[purchase][jid] = refund.amount_cents
            continue
        if len(purchases) == 1:
            at_checkout[next(iter(purchases))][jid] = refund.amount_cents
        pending.append((refund, store, rows, purchases))
    for refund, store, rows, purchases in pending:
        jid = refund.transaction_journal_id
        candidates = []
        for split, product, price in rows:
            net_cents = split.amount_cents + sum(
                cents for other, cents in at_checkout[split.transaction_journal_id].items() if other != jid)
            candidates.append(RefundCandidate(
                purchase_journal_id=split.transaction_journal_id, product_id=product.id, product_name=product.name,
                quantity=(price.quantity if price else None) or 1, line_total=split.amount_cents / 100,
                regular_price=price.regular_price if price else None, is_discount=price.is_discount if price else False,
                checkout_paid_price=(net_cents + refund.amount_cents) / 100, net_paid_price=net_cents / 100,
            ))
        state.partial_choices[jid] = purchases
        state.cases.append(RefundReviewCase(
            kind="partial_refund", journal_ids=[jid], store_account_id=store,
            purchase_date=refund.tx_date, firefly_transaction_id=refund.firefly_transaction_id,
            description=refund.description, amount=refund.amount_cents / 100, candidates=candidates,
        ))
        state.suspended_journals.update(purchases)


def receipt_refunds(session: Session) -> ReceiptRefunds:
    state = ReceiptRefunds()
    stores = dict(session.exec(select(RefundAccountMapping.liability_account_id, RefundAccountMapping.store_account_id)).all())
    if not stores:
        return state
    _historical_partial_refunds(session, state, stores)
    groups = select(FireflySyncedSplit.firefly_transaction_id).where(
        col(FireflySyncedSplit.firefly_expense_account_id).in_(stores.keys()))
    receipts = session.exec(select(Receipt).where(
        col(Receipt.firefly_transaction_id).in_(groups) | col(Receipt.firefly_voucher_transaction_id).in_(groups)
    ).options(selectinload(Receipt.items).selectinload(ReceiptItem.product).selectinload(Product.brand))).all()
    if not receipts:
        return state
    gids = {gid for r in receipts for gid in (r.firefly_transaction_id, r.firefly_voucher_transaction_id) if gid is not None}
    by_group = defaultdict(list)
    for split in session.exec(select(FireflySyncedSplit).where(col(FireflySyncedSplit.firefly_transaction_id).in_(gids))):
        by_group[split.firefly_transaction_id].append(split)
    observed = {s.transaction_journal_id for rows in by_group.values() for s in rows}
    links = {p.transaction_journal_id: p for p in session.exec(select(ReceiptItemJournal).where(
        col(ReceiptItemJournal.firefly_transaction_id).in_(gids) | col(ReceiptItemJournal.transaction_journal_id).in_(observed)
    ))}
    # Sync fills a receipt split's product from its description, so only a price record proves a linked purchase.
    purchases = set(session.exec(select(PriceRecord.transaction_journal_id).where(
        PriceRecord.source_type == "firefly_sync", col(PriceRecord.transaction_journal_id).in_(observed))))
    decisions = {d.transaction_journal_id: d for d in session.exec(select(PartialRefundDecision).where(
        col(PartialRefundDecision.transaction_journal_id).in_(observed),
        col(PartialRefundDecision.receipt_item_id).is_not(None),
    ))}
    matches = {}
    for r in receipts:
        splits = by_group[r.firefly_transaction_id] + by_group[r.firefly_voucher_transaction_id]
        matches.update(_match_receipt(state, r, splits, links, stores, purchases, decisions))
    if state.affected_lines or state.unit_returns:
        priced = _legacy_prices(session, state, {i for ids in matches.values() for i in ids})
        state.duplicate_price_journals.update(j for j, ids in matches.items() if ids and ids <= priced)
    return state

from fastapi import HTTPException

from app.models.receipt import Receipt, ReceiptItem
from app.services.vouchers import to_cents


type PlannedSplit = tuple[ReceiptItem, int, str]


def _allocate_weighted_cents(weights: list[int], target_cents: int) -> list[int]:
    """Largest-remainder allocation, reserving a cent for each entry."""
    count = len(weights)
    if not count:
        raise HTTPException(422, "Receipt has no positive billable items to push")
    if target_cents < count:
        raise HTTPException(422, f"Receipt total ({target_cents / 100:.2f}) is too small to allocate "
                            f"at least €0.01 to each of {count} billable items")
    distributable = target_cents - count
    safe_weights = [max(1, w) for w in weights]
    total_weight = sum(safe_weights)
    quotients = [(distributable * w) // total_weight for w in safe_weights]
    remainders = [(distributable * w) % total_weight for w in safe_weights]
    order = sorted(range(count), key=lambda i: (-remainders[i], -safe_weights[i], i))
    for idx in order[:distributable - sum(quotients)]:
        quotients[idx] += 1
    return [1 + q for q in quotients]


def _expand_billable_split_units(billable_items: list[ReceiptItem]) -> list[PlannedSplit]:
    units = []
    for item in billable_items:
        total_cents = max(1, round(item.line_total * 100))
        if item.product and item.product.sale_mode == "loose_weight":
            units.append((item, total_cents, f"{item.quantity:g} {item.unit}"))
            continue
        pack_qty = max(1, int(round(item.quantity)))
        base_cents, remainder = divmod(total_cents, pack_qty)
        for idx in range(pack_qty):
            units.append((item, max(1, base_cents + (idx < remainder)), ""))
    return units


def _partition_split_units_for_vouchers(
    split_units: list[PlannedSplit], allocated_cents: list[int], voucher_cents: int,
) -> tuple[list[PlannedSplit], list[PlannedSplit]]:
    voucher, card = [], []
    remaining = voucher_cents
    for (item, _, note), cents in zip(split_units, allocated_cents, strict=True):
        suffix = f" ({note})" if note else ""
        if remaining <= 0:
            card.append((item, cents, suffix))
        elif cents <= remaining:
            voucher.append((item, cents, suffix))
            remaining -= cents
        else:
            voucher.append((item, remaining, f"{suffix} [Voucher]"))
            card.append((item, cents - remaining, f"{suffix} [Card Remainder]"))
            remaining = 0
    return voucher, card


def receipt_payment_parts(receipt: Receipt) -> tuple[list[PlannedSplit], list[PlannedSplit]]:
    items = sorted((i for i in receipt.items if i.line_total > 0), key=lambda i: i.id or 0)
    units = _expand_billable_split_units(items)
    total = round(receipt.total_amount * 100)
    amounts = _allocate_weighted_cents([w for _, w, _ in units], total)
    voucher = receipt.voucher_count * to_cents(receipt.voucher_unit_value)
    if receipt.payment_mode == "split_vouchers" and total > voucher:
        return _partition_split_units_for_vouchers(units, amounts, voucher)
    return [(item, cents, f" ({note})" if note else "")
            for (item, _, note), cents in zip(units, amounts, strict=True)], []

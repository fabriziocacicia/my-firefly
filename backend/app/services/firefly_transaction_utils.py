from datetime import date, time
from typing import Any


type JournalRows = dict[int, tuple[int, dict[str, Any]]]


def index_journals(groups: list[dict[str, Any]], *, require_direction: bool = False) -> JournalRows:
    """A group may span pages; never discard its other journals by indexing only the group ID."""
    rows: JournalRows = {}
    for group in groups:
        group_id = parse_id(group.get("id")) if isinstance(group, dict) else None
        attrs = group.get("attributes") if group_id else None
        splits = attrs.get("transactions") if isinstance(attrs, dict) else None
        if not group_id or not isinstance(splits, list) or not splits:
            raise RuntimeError(f"Firefly returned an invalid transaction group: {group_id}")
        for split in splits:
            jid = parse_id(split.get("transaction_journal_id")) if isinstance(split, dict) else None
            if not jid:
                raise RuntimeError(f"Firefly group {group_id} has a row without a valid journal ID")
            if require_direction and not (
                split.get("type") and parse_id(split.get("source_id")) and parse_id(split.get("destination_id"))
            ):
                raise RuntimeError(f"Firefly transaction journal {jid} has incomplete movement data")
            rows[jid] = (group_id, split)
    return rows


def parse_id(raw_id: object) -> int | None:
    if isinstance(raw_id, (int, str)) and str(raw_id).isascii() and str(raw_id).isdigit():
        return int(raw_id) or None
    return None


def parse_transaction_date(raw_date: object) -> date:
    text = str(raw_date or "").strip()
    try:
        return date.fromisoformat(text[:10])
    except ValueError as exc:
        raise RuntimeError("Firefly returned an invalid transaction date") from exc


def parse_transaction_time(raw_date: object) -> str | None:
    text = str(raw_date or "").strip()
    if len(text) >= 19 and text[10] in ("T", " "):
        candidate = text[11:19]
        try:
            time.fromisoformat(candidate)
            return candidate
        except ValueError:
            return None
    return None


def parse_amount_cents(raw_amount: object) -> int:
    try:
        return round(float(str(raw_amount)) * 100)
    except (OverflowError, ValueError) as exc:
        raise RuntimeError("Firefly returned an invalid transaction amount") from exc

from datetime import date, time


def parse_account_id(raw_account_id: object) -> int | None:
    try:
        return int(raw_account_id) if raw_account_id is not None else None
    except (TypeError, ValueError):
        return None


def parse_transaction_date(raw_date: object) -> date:
    text = str(raw_date or "").strip()
    if len(text) >= 10:
        try:
            return date.fromisoformat(text[:10])
        except ValueError:
            pass
    return date.today()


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
        return round(float(str(raw_amount or "0")) * 100)
    except (TypeError, ValueError):
        return 0

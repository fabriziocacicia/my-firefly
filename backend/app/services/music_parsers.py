from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
import email
from email import policy
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
import re
from typing import Any, Optional, Sequence
from zoneinfo import ZoneInfo

ROME_TZ = ZoneInfo("Europe/Rome")

_RTF_SKIP_DESTINATIONS = frozenset(
    {
        "fonttbl",
        "colortbl",
        "expandedcolortbl",
        "stylesheet",
        "info",
        "pict",
        "object",
        "header",
        "headerl",
        "headerr",
        "headerf",
        "footer",
        "footerl",
        "footerr",
        "footerf",
        "themedata",
        "colorschememapping",
        "datastore",
        "latentstyles",
        "fldinst",
    }
)

_AUDIO_FORMATS = frozenset({"FLAC", "WAV", "AIFF", "MP3", "ALAC", "AAC"})

_TZ_ALIASES = {
    "CET": timezone(timedelta(hours=1)),
    "CEST": timezone(timedelta(hours=2)),
    "UTC": timezone.utc,
    "GMT": timezone.utc,
}


class MusicReceiptParseError(ValueError):
    """Raised when a music store receipt cannot be parsed."""


@dataclass(frozen=True)
class ParsedMusicTrack:
    position: int
    track_name: str
    artist: Optional[str] = None
    title: Optional[str] = None
    audio_format: Optional[str] = None
    item_kind: str = "track"
    amount_cents: int = 0


@dataclass(frozen=True)
class ParsedMusicOrder:
    provider: str
    purchase_date: date
    purchase_time: Optional[str]
    external_order_id: Optional[str]
    total_cents: int
    tracks: list[ParsedMusicTrack]
    warnings: list[str] = field(default_factory=list)


def allocate_cents_proportionally(
    total_cents: int, weights: Sequence[int]
) -> list[int]:
    """Allocate `total_cents` across items using largest-remainder integer math."""
    if total_cents < 0:
        raise ValueError("total_cents must be non-negative")
    if not weights:
        return []
    if any(w < 0 for w in weights):
        raise ValueError("weights must be non-negative")

    weight_sum = sum(weights)
    effective_weights = list(weights) if weight_sum > 0 else [1] * len(weights)
    effective_sum = sum(effective_weights)

    base = [(total_cents * w) // effective_sum for w in effective_weights]
    remainder = total_cents - sum(base)
    if remainder == 0:
        return base

    remainders = [
        ((total_cents * w) % effective_sum, idx)
        for idx, w in enumerate(effective_weights)
    ]
    remainders.sort(key=lambda item: (-item[0], item[1]))
    for _, idx in remainders[:remainder]:
        base[idx] += 1
    return base


class _HTMLTextExtractor(HTMLParser):
    _BLOCK_TAGS = frozenset(
        {"p", "div", "br", "tr", "td", "th", "li", "h1", "h2", "h3", "h4", "h5", "h6"}
    )

    def __init__(self) -> None:
        super().__init__()
        self._parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs) -> None:
        lower = tag.lower()
        if lower in ("script", "style"):
            self._skip_depth += 1
        elif lower in self._BLOCK_TAGS and self._skip_depth == 0:
            self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        lower = tag.lower()
        if lower in ("script", "style") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif lower in self._BLOCK_TAGS and self._skip_depth == 0:
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def get_text(self) -> str:
        return "".join(self._parts)


def rtf_to_text(raw: str) -> str:
    """Convert an RTF document (including macOS Mail exports) to plain UTF-8 text."""
    out: list[str] = []
    hex_buf = bytearray()
    stack: list[tuple[int, bool]] = []
    uc = 1
    skip = False
    skip_chars = 0
    expect_dest = False
    pending_high_surrogate: Optional[int] = None
    i = 0
    n = len(raw)

    def flush_hex() -> None:
        if hex_buf:
            out.append(hex_buf.decode("cp1252", errors="replace"))
            hex_buf.clear()

    def clear_surrogate() -> None:
        nonlocal pending_high_surrogate
        pending_high_surrogate = None

    while i < n:
        ch = raw[i]

        if ch == "{":
            clear_surrogate()
            flush_hex()
            stack.append((uc, skip))
            expect_dest = True
            i += 1
            continue

        if ch == "}":
            clear_surrogate()
            flush_hex()
            if stack:
                uc, skip = stack.pop()
            skip_chars = 0
            expect_dest = False
            i += 1
            continue

        if ch == "\\":
            i += 1
            if i >= n:
                break
            nxt = raw[i]

            if nxt in ("\\", "{", "}"):
                expect_dest = False
                clear_surrogate()
                if skip_chars > 0:
                    skip_chars -= 1
                elif not skip:
                    flush_hex()
                    out.append(nxt)
                i += 1
                continue

            if nxt == "*":
                clear_surrogate()
                flush_hex()
                if expect_dest:
                    skip = True
                expect_dest = False
                i += 1
                continue

            if nxt == "'":
                expect_dest = False
                clear_surrogate()
                hex_digits = raw[i + 1 : i + 3]
                if len(hex_digits) == 2:
                    try:
                        byte_val = int(hex_digits, 16)
                        if skip_chars > 0:
                            skip_chars -= 1
                        elif not skip:
                            hex_buf.append(byte_val)
                        i += 3
                        continue
                    except ValueError:
                        pass
                i += 1
                continue

            if nxt in ("\r", "\n"):
                clear_surrogate()
                flush_hex()
                expect_dest = False
                if not skip:
                    out.append("\n")
                if nxt == "\r" and i + 1 < n and raw[i + 1] == "\n":
                    i += 2
                else:
                    i += 1
                continue

            if nxt == "~":
                clear_surrogate()
                flush_hex()
                expect_dest = False
                if skip_chars > 0:
                    skip_chars -= 1
                elif not skip:
                    out.append(" ")
                i += 1
                continue

            if nxt == "_":
                clear_surrogate()
                flush_hex()
                expect_dest = False
                if skip_chars > 0:
                    skip_chars -= 1
                elif not skip:
                    out.append("-")
                i += 1
                continue

            # Parse control word + optional signed integer parameter
            j = i
            while j < n and raw[j].isalpha():
                j += 1
            word = raw[i:j]
            k = j
            if k < n and (raw[k] == "-" or raw[k].isdigit()):
                k += 1
                while k < n and raw[k].isdigit():
                    k += 1
            param_str = raw[j:k]
            param = int(param_str) if param_str and param_str != "-" else None
            if k < n and raw[k] == " ":
                k += 1

            was_expecting_dest = expect_dest
            expect_dest = False

            if was_expecting_dest and word in _RTF_SKIP_DESTINATIONS:
                clear_surrogate()
                skip = True
                i = k
                continue

            if word == "uc" and param is not None:
                uc = max(0, param)
                i = k
                continue

            if word == "u" and param is not None:
                flush_hex()
                code = param if param >= 0 else param + 65536
                if not skip:
                    if 0xD800 <= code <= 0xDBFF:
                        pending_high_surrogate = code
                    elif 0xDC00 <= code <= 0xDFFF:
                        if pending_high_surrogate is not None:
                            combined = (
                                0x10000
                                + ((pending_high_surrogate - 0xD800) << 10)
                                + (code - 0xDC00)
                            )
                            out.append(chr(combined))
                            pending_high_surrogate = None
                    else:
                        clear_surrogate()
                        if code in (8232, 8233):
                            out.append("\n")
                        elif 0 <= code <= 0x10FFFF:
                            out.append(chr(code))
                else:
                    clear_surrogate()
                skip_chars = uc
                i = k
                continue

            clear_surrogate()
            if word in ("par", "line", "cell", "row"):
                flush_hex()
                if not skip:
                    out.append("\n")
            elif word == "tab":
                flush_hex()
                if not skip:
                    out.append("\t")

            i = k
            continue

        expect_dest = False
        if ch in ("\r", "\n"):
            i += 1
            continue

        if skip_chars > 0:
            skip_chars -= 1
            i += 1
            continue

        clear_surrogate()
        if not skip:
            flush_hex()
            if not (0xD800 <= ord(ch) <= 0xDFFF):
                out.append(ch)
        i += 1

    flush_hex()
    return "".join(out)


def _normalize_text(text: str) -> str:
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = cleaned.replace("\u00a0", " ").replace("\u2028", "\n").replace("\u2029", "\n")
    lines = [line.strip() for line in cleaned.split("\n")]
    return "\n".join(lines).strip()


def _decode_bytes(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _safe_part_text(part) -> Optional[str]:
    content: Any = None
    try:
        content = part.get_content()
    except (LookupError, KeyError, ValueError, TypeError):
        raw_payload = part.get_payload(decode=True)
        if isinstance(raw_payload, bytes):
            return _decode_bytes(raw_payload)
        return str(raw_payload) if raw_payload is not None else None

    if isinstance(content, bytes):
        return _decode_bytes(content)
    return str(content) if content is not None else None


def _extract_eml_text(data: bytes) -> str:
    msg = email.message_from_bytes(data, policy=policy.default)
    parts: list[str] = []
    if msg.get("Date"):
        parts.append(f"Date: {msg.get('Date')}")

    plain_body: Optional[str] = None
    html_body: Optional[str] = None

    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_disposition() == "attachment":
                continue
            ctype = part.get_content_type()
            if ctype == "text/plain" and plain_body is None:
                plain_body = _safe_part_text(part)
            elif ctype == "text/html" and html_body is None:
                html_body = _safe_part_text(part)
    else:
        ctype = msg.get_content_type()
        content = _safe_part_text(msg)
        if ctype == "text/html":
            html_body = content
        else:
            plain_body = content

    if plain_body is not None:
        parts.append(plain_body)
    elif html_body is not None:
        extractor = _HTMLTextExtractor()
        extractor.feed(html_body)
        parts.append(extractor.get_text())

    return _normalize_text("\n".join(parts))


def extract_receipt_text(
    *,
    raw_text: Optional[str] = None,
    file_bytes: Optional[bytes] = None,
    filename: Optional[str] = None,
) -> str:
    """Normalize pasted text or `.txt`/`.rtf`/`.eml` upload bytes into clean plain text."""
    if file_bytes is not None:
        ext = f".{filename.rsplit('.', 1)[-1].lower()}" if filename and "." in filename else ""
        decoded = _decode_bytes(file_bytes)
        if ext == ".eml" or (ext == "" and re.search(r"^Content-Type:", decoded, re.M | re.I)):
            return _extract_eml_text(file_bytes)
        if ext == ".rtf" or decoded.lstrip().startswith("{\\rtf"):
            return _normalize_text(rtf_to_text(decoded))
        return _normalize_text(decoded)

    if raw_text is not None:
        if raw_text.lstrip().startswith("{\\rtf"):
            return _normalize_text(rtf_to_text(raw_text))
        return _normalize_text(raw_text)

    raise MusicReceiptParseError("Provide receipt text or upload a receipt file.")


def _parse_money_to_cents(raw: str) -> int:
    normalized = raw.strip().replace(",", ".")
    return int(round(float(normalized) * 100))


def _parse_email_date_header(text: str) -> Optional[tuple[date, str]]:
    match = re.search(r"^Date:\s*(.+)$", text, re.MULTILINE | re.IGNORECASE)
    if not match:
        return None
    raw_val = match.group(1).strip()

    # macOS Mail plain-text export: "17 November 2026 at 17:35:24 CET"
    macos_match = re.match(
        r"^(\d{1,2}\s+[A-Za-z]+\s+\d{4})\s+at\s+(\d{1,2}:\d{2}:\d{2})(?:\s+([A-Za-z0-9:+-]+))?$",
        raw_val,
    )
    if macos_match:
        try:
            dt = datetime.strptime(
                f"{macos_match.group(1)} {macos_match.group(2)}", "%d %B %Y %H:%M:%S"
            )
            tz_token = (macos_match.group(3) or "").upper()
            tz = _TZ_ALIASES.get(tz_token, ROME_TZ)
            local_dt = dt.replace(tzinfo=tz).astimezone(ROME_TZ)
            return local_dt.date(), local_dt.strftime("%H:%M")
        except ValueError:
            pass

    try:
        parsed = parsedate_to_datetime(raw_val)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=ROME_TZ)
        local_dt = parsed.astimezone(ROME_TZ)
        return local_dt.date(), local_dt.strftime("%H:%M")
    except Exception:
        return None


def _parse_traxsource_purchased_on(text: str) -> Optional[date]:
    match = re.search(r"Purchased on:\s*([^\n]+)", text, re.IGNORECASE)
    if not match:
        return None
    raw_date = re.sub(r"(\d+)(?:st|nd|rd|th)", r"\1", match.group(1).strip())
    for fmt in ("%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(raw_date, fmt).date()
        except ValueError:
            continue
    return None


def _strip_traxsource_label(track_line: str) -> tuple[str, Optional[str], Optional[str]]:
    """Strip trailing ' - <Label>' when present and extract optional artist/title."""
    clean = track_line.strip()
    if clean.count(" - ") >= 2:
        clean = clean.rsplit(" - ", 1)[0].strip()
    if " - " in clean:
        artist, title = clean.split(" - ", 1)
        return clean, artist.strip() or None, title.strip() or None
    return clean, None, None


def parse_traxsource_receipt(text: str) -> ParsedMusicOrder:
    """Parse a normalized Traxsource confirmation email or RTF export."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]

    order_match = re.search(
        r"Order Number:\s*(txn_[A-Za-z0-9]+|\S+)", text, re.IGNORECASE
    )
    external_order_id = order_match.group(1).strip() if order_match else None

    header_dt = _parse_email_date_header(text)
    if header_dt is not None:
        purchase_date, purchase_time = header_dt
    else:
        purchased_on = _parse_traxsource_purchased_on(text)
        if purchased_on is None:
            raise MusicReceiptParseError("Could not find purchase date in Traxsource receipt.")
        purchase_date, purchase_time = purchased_on, None

    total_match = re.search(
        r"\bTotal\s*\(EUR\)\s*:?\s*€\s*([0-9]+(?:[.,][0-9]{2})?)", text, re.IGNORECASE
    )
    if not total_match:
        raise MusicReceiptParseError("Could not find 'Total (EUR)' in Traxsource receipt.")
    total_cents = _parse_money_to_cents(total_match.group(1))

    # Locate the track section between Purchased on and summary lines
    start_idx = 0
    for idx, line in enumerate(lines):
        if line.lower().startswith("purchased on:"):
            start_idx = idx + 1
            break

    end_idx = len(lines)
    for idx in range(start_idx, len(lines)):
        low = lines[idx].lower()
        if low.startswith(("discount:", "order total", "subtotal (eur)", "total (eur)")):
            end_idx = idx
            break

    track_lines = lines[start_idx:end_idx]
    extracted: list[tuple[str, Optional[str], Optional[str], int]] = []
    i = 0
    while i < len(track_lines):
        price_match = re.match(r"^\$\s*([0-9]+(?:[.,][0-9]{2})?)$", track_lines[i])
        if price_match and i >= 1:
            weight = _parse_money_to_cents(price_match.group(1))
            track_name, artist, title = _strip_traxsource_label(track_lines[i - 1])
            extracted.append((track_name, artist, title, weight))
        i += 1

    if not extracted:
        raise MusicReceiptParseError("No tracks found in Traxsource receipt.")

    allocations = allocate_cents_proportionally(
        total_cents, [item[3] for item in extracted]
    )
    tracks = [
        ParsedMusicTrack(
            position=idx,
            track_name=name,
            artist=artist,
            title=title,
            item_kind="track",
            amount_cents=cents,
        )
        for idx, ((name, artist, title, _), cents) in enumerate(
            zip(extracted, allocations)
        )
    ]

    return ParsedMusicOrder(
        provider="traxsource",
        purchase_date=purchase_date,
        purchase_time=purchase_time,
        external_order_id=external_order_id,
        total_cents=total_cents,
        tracks=tracks,
    )


def _parse_beatport_datetime(text: str) -> tuple[date, Optional[str]]:
    match = re.search(
        r"Purchase Date:\s*(\d{2}/\d{2}/\d{4}\s+\d{1,2}:\d{2}:\d{2}\s+[AP]M)",
        text,
        re.IGNORECASE,
    )
    if match:
        try:
            utc_dt = datetime.strptime(
                re.sub(r"\s+", " ", match.group(1).strip().upper()),
                "%m/%d/%Y %I:%M:%S %p",
            ).replace(tzinfo=timezone.utc)
            local_dt = utc_dt.astimezone(ROME_TZ)
            return local_dt.date(), local_dt.strftime("%H:%M")
        except ValueError:
            pass

    header_dt = _parse_email_date_header(text)
    if header_dt is not None:
        return header_dt

    raise MusicReceiptParseError("Could not find purchase date in Beatport receipt.")


_BEATPORT_SUMMARY_RE = re.compile(
    r"^(?:subtotal|discounts|vat|credit|total)(?:\s*:|\s*-?€|\s*$)",
    re.IGNORECASE,
)


def parse_beatport_receipt(text: str) -> ParsedMusicOrder:
    """Parse a normalized Beatport confirmation receipt."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]

    invoice_match = re.search(r"Invoice Number:\s*#?(\d+)", text, re.IGNORECASE)
    external_order_id = invoice_match.group(1) if invoice_match else None

    purchase_date, purchase_time = _parse_beatport_datetime(text)

    total_match = re.search(
        r"(?:^|\n)\bTotal\s*:?\s*€\s*([0-9]+(?:[.,][0-9]{2})?)",
        text,
        re.IGNORECASE,
    )
    if not total_match:
        raise MusicReceiptParseError("Could not find 'Total' in Beatport receipt.")
    total_cents = _parse_money_to_cents(total_match.group(1))

    start_idx = 0
    for idx, line in enumerate(lines):
        if line.lower() == "tracks":
            start_idx = idx + 1
            break

    end_idx = len(lines)
    for idx in range(start_idx, len(lines)):
        if _BEATPORT_SUMMARY_RE.match(lines[idx]):
            end_idx = idx
            break

    track_lines = lines[start_idx:end_idx]
    extracted: list[tuple[str, str, str, str, int]] = []
    i = 0
    while i + 4 < len(track_lines):
        track_id_line = track_lines[i]
        title_line = track_lines[i + 1]
        artist_line = track_lines[i + 2]
        fmt_line = track_lines[i + 3].upper()
        price_line = track_lines[i + 4]
        price_match = re.match(r"^€\s*([0-9]+(?:[.,][0-9]{2})?)$", price_line)
        if re.match(r"^\d+$", track_id_line) and fmt_line in _AUDIO_FORMATS and price_match:
            weight = _parse_money_to_cents(price_match.group(1))
            extracted.append(
                (f"{artist_line} - {title_line}", artist_line, title_line, fmt_line, weight)
            )
            i += 5
        else:
            i += 1

    if not extracted:
        raise MusicReceiptParseError("No tracks found in Beatport receipt.")

    allocations = allocate_cents_proportionally(
        total_cents, [item[4] for item in extracted]
    )
    tracks = [
        ParsedMusicTrack(
            position=idx,
            track_name=track_name,
            artist=artist,
            title=title,
            audio_format=audio_format,
            item_kind="track",
            amount_cents=cents,
        )
        for idx, ((track_name, artist, title, audio_format, _), cents) in enumerate(
            zip(extracted, allocations)
        )
    ]

    return ParsedMusicOrder(
        provider="beatport",
        purchase_date=purchase_date,
        purchase_time=purchase_time,
        external_order_id=external_order_id,
        total_cents=total_cents,
        tracks=tracks,
    )


def parse_music_receipt(
    provider: str,
    *,
    raw_text: Optional[str] = None,
    file_bytes: Optional[bytes] = None,
    filename: Optional[str] = None,
) -> ParsedMusicOrder:
    """Parse a bulk music receipt for supported providers (`beatport`, `traxsource`)."""
    clean_provider = provider.strip().lower()
    if clean_provider not in ("beatport", "traxsource"):
        raise MusicReceiptParseError(
            f"Bulk receipt import is only supported for beatport and traxsource (got '{clean_provider}')."
        )

    text = extract_receipt_text(
        raw_text=raw_text, file_bytes=file_bytes, filename=filename
    )
    if not text:
        raise MusicReceiptParseError("Receipt input is empty.")

    if clean_provider == "traxsource":
        return parse_traxsource_receipt(text)
    return parse_beatport_receipt(text)

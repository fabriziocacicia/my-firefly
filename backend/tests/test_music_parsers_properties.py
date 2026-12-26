from itertools import product
import string

from hypothesis import given, settings, strategies as st
import pytest

from app.services.music_parsers import (
    MusicReceiptParseError,
    allocate_cents_proportionally,
    parse_beatport_receipt,
    parse_music_receipt,
    parse_traxsource_receipt,
    rtf_to_text,
)

_BEATPORT_SUMMARY_KEYWORDS = frozenset(
    {"subtotal", "discounts", "vat", "credit", "total"}
)
_SAFE_TOKEN = st.text(
    alphabet=string.ascii_letters + string.digits,
    min_size=1,
    max_size=12,
).filter(lambda s: s.lower() not in _BEATPORT_SUMMARY_KEYWORDS)
_AUDIO_FORMAT = st.sampled_from(["FLAC", "WAV", "AIFF", "MP3", "ALAC", "AAC"])


@given(
    total_cents=st.integers(min_value=0, max_value=1_000_000),
    weights=st.lists(st.integers(min_value=0, max_value=10_000), max_size=25),
)
def test_allocate_cents_proportionally_conservation_and_monotonicity(
    total_cents: int, weights: list[int]
) -> None:
    allocated = allocate_cents_proportionally(total_cents, weights)
    assert len(allocated) == len(weights)
    if not weights:
        assert allocated == []
        return

    assert sum(allocated) == total_cents
    assert all(c >= 0 for c in allocated)

    if sum(weights) == 0:
        assert max(allocated) - min(allocated) <= 1
        return

    for (w1, a1), (w2, a2) in product(zip(weights, allocated), zip(weights, allocated)):
        if w1 > w2:
            assert a1 >= a2
        elif w1 == w2:
            assert abs(a1 - a2) <= 1


@given(
    total_cents=st.integers(min_value=-1_000, max_value=1_000),
    weights=st.lists(st.integers(min_value=-5, max_value=10), min_size=1, max_size=5),
)
def test_allocate_cents_proportionally_rejects_negative_inputs(
    total_cents: int, weights: list[int]
) -> None:
    if total_cents < 0 or any(w < 0 for w in weights):
        with pytest.raises(ValueError):
            allocate_cents_proportionally(total_cents, weights)


@given(raw=st.text(max_size=200))
def test_rtf_to_text_never_crashes_or_emits_lone_surrogates(raw: str) -> None:
    out = rtf_to_text(raw)
    assert isinstance(out, str)
    assert all(not (0xD800 <= ord(ch) <= 0xDFFF) for ch in out)


@given(
    fragments=st.lists(
        st.one_of(
            st.just("{"),
            st.just("}"),
            st.just("\\*"),
            st.just("\\par "),
            st.just("\\tab "),
            st.just("{\\fonttbl Arial}"),
            st.builds(lambda n: f"\\u{n}?", st.integers(min_value=-32768, max_value=65535)),
            st.builds(lambda n: f"\\'{n:02x}", st.integers(min_value=0, max_value=255)),
            st.builds(lambda n: f"\\uc{n} ", st.integers(min_value=0, max_value=4)),
            st.text(alphabet=string.ascii_letters + " 0123456789", max_size=10),
        ),
        max_size=40,
    )
)
def test_rtf_to_text_synthetic_rtf_fragments_safe(fragments: list[str]) -> None:
    raw = "".join(fragments)
    out = rtf_to_text(raw)
    assert isinstance(out, str)
    assert all(not (0xD800 <= ord(ch) <= 0xDFFF) for ch in out)


@given(
    plain=st.text(
        alphabet=string.ascii_letters + string.digits + " -.,:()€$",
        max_size=100,
    )
)
def test_rtf_to_text_plain_ascii_passthrough(plain: str) -> None:
    assert rtf_to_text(plain) == plain


@given(
    order_suffix=_SAFE_TOKEN,
    year=st.integers(min_value=2020, max_value=2030),
    month=st.integers(min_value=1, max_value=12),
    day=st.integers(min_value=1, max_value=28),
    total_cents=st.integers(min_value=0, max_value=50_000),
    tracks=st.lists(
        st.tuples(_SAFE_TOKEN, _SAFE_TOKEN, _SAFE_TOKEN, st.integers(min_value=1, max_value=1_000)),
        min_size=1,
        max_size=8,
    ),
)
def test_parse_traxsource_receipt_round_trip(
    order_suffix: str,
    year: int,
    month: int,
    day: int,
    total_cents: int,
    tracks: list[tuple[str, str, str, int]],
) -> None:
    month_names = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ]
    order_id = f"txn_{order_suffix}"
    lines = [
        f"Order Number: {order_id}",
        f"Purchased on: {month_names[month - 1]} {day}, {year}",
    ]
    for artist, title, label, price_cents in tracks:
        lines.append(f"{artist} - {title} - {label}")
        lines.append(f"${price_cents / 100:.2f}")
    lines.append(f"Total (EUR): €{total_cents / 100:.2f}")

    parsed = parse_traxsource_receipt("\n".join(lines))
    assert parsed.provider == "traxsource"
    assert parsed.external_order_id == order_id
    assert parsed.total_cents == total_cents
    assert len(parsed.tracks) == len(tracks)
    assert [t.position for t in parsed.tracks] == list(range(len(tracks)))
    assert sum(t.amount_cents for t in parsed.tracks) == total_cents


@given(
    invoice_id=st.integers(min_value=1, max_value=999_999_999),
    year=st.integers(min_value=2020, max_value=2030),
    month=st.integers(min_value=1, max_value=12),
    day=st.integers(min_value=1, max_value=28),
    total_cents=st.integers(min_value=0, max_value=50_000),
    tracks=st.lists(
        st.tuples(
            st.integers(min_value=1000, max_value=99_999_999),
            _SAFE_TOKEN,
            _SAFE_TOKEN,
            _AUDIO_FORMAT,
            st.integers(min_value=1, max_value=1_000),
        ),
        min_size=1,
        max_size=8,
    ),
)
def test_parse_beatport_receipt_round_trip(
    invoice_id: int,
    year: int,
    month: int,
    day: int,
    total_cents: int,
    tracks: list[tuple[int, str, str, str, int]],
) -> None:
    lines = [
        f"Invoice Number: #{invoice_id}",
        f"Purchase Date: {month:02d}/{day:02d}/{year} 12:00:00 PM",
        "Tracks",
    ]
    for tid, title, artist, fmt, price_cents in tracks:
        lines.extend([str(tid), title, artist, fmt, f"€{price_cents / 100:.2f}"])
    lines.append(f"Total: €{total_cents / 100:.2f}")

    parsed = parse_beatport_receipt("\n".join(lines))
    assert parsed.provider == "beatport"
    assert parsed.external_order_id == str(invoice_id)
    assert parsed.total_cents == total_cents
    assert len(parsed.tracks) == len(tracks)
    assert [t.position for t in parsed.tracks] == list(range(len(tracks)))
    assert sum(t.amount_cents for t in parsed.tracks) == total_cents


@given(
    provider=st.sampled_from(["beatport", "traxsource"]),
    raw_text=st.text(max_size=300),
)
@settings(max_examples=200)
def test_parse_music_receipt_fuzz_text_only_raises_domain_error(
    provider: str, raw_text: str
) -> None:
    try:
        order = parse_music_receipt(provider, raw_text=raw_text)
    except MusicReceiptParseError:
        return
    assert sum(t.amount_cents for t in order.tracks) == order.total_cents


@given(
    provider=st.sampled_from(["beatport", "traxsource"]),
    file_bytes=st.binary(max_size=300),
    ext=st.sampled_from(["", ".txt", ".rtf", ".eml"]),
)
@settings(max_examples=200)
def test_parse_music_receipt_fuzz_bytes_only_raises_domain_error(
    provider: str, file_bytes: bytes, ext: str
) -> None:
    filename = f"receipt{ext}" if ext else None
    try:
        order = parse_music_receipt(provider, file_bytes=file_bytes, filename=filename)
    except MusicReceiptParseError:
        return
    assert sum(t.amount_cents for t in order.tracks) == order.total_cents

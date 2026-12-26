from datetime import date, time

from hypothesis import given, strategies as st
import pytest

from app.services.firefly_transaction_utils import (
    index_journals,
    parse_amount_cents,
    parse_id,
    parse_transaction_date,
    parse_transaction_time,
)


@given(n=st.integers(min_value=1, max_value=10**12))
def test_parse_id_positive_int_and_ascii_string_round_trip(n: int) -> None:
    assert parse_id(n) == n
    assert parse_id(str(n)) == n


@given(
    raw=st.one_of(
        st.none(),
        st.booleans(),
        st.integers(min_value=-10**9, max_value=0),
        st.floats(allow_nan=True, allow_infinity=True),
        st.sampled_from(["", "0", "-1", "١٢٣", "१२३", "12a", " 12 "]),
        st.text(max_size=20),
    )
)
def test_parse_id_strict_output_contract(raw: object) -> None:
    result = parse_id(raw)
    if result is not None:
        assert type(result) is int
        assert result > 0
    if isinstance(raw, bool) or raw is None or isinstance(raw, float):
        assert result is None
    if raw == "١٢٣" or raw == "१२३":
        assert result is None


@given(
    d=st.dates(min_value=date(1970, 1, 1), max_value=date(2100, 12, 31)),
    t=st.times(),
    sep=st.sampled_from(["T", " "]),
    suffix=st.sampled_from(["", "+00:00", "+01:00", "Z"]),
)
def test_parse_transaction_date_and_time_round_trip(
    d: date, t: time, sep: str, suffix: str
) -> None:
    t_sec = t.replace(microsecond=0)
    raw = f"{d.isoformat()}{sep}{t_sec.isoformat()}{suffix}"
    assert parse_transaction_date(raw) == d
    assert parse_transaction_time(raw) == t_sec.isoformat()


@given(raw=st.text(max_size=40))
def test_parse_transaction_date_and_time_fuzz_safe(raw: str) -> None:
    try:
        parsed_date = parse_transaction_date(raw)
        assert isinstance(parsed_date, date)
    except RuntimeError:
        pass

    parsed_time = parse_transaction_time(raw)
    if parsed_time is not None:
        assert len(parsed_time) == 8
        assert isinstance(time.fromisoformat(parsed_time), time)


@given(cents=st.integers(min_value=-10_000_000, max_value=10_000_000))
def test_parse_amount_cents_round_trip(cents: int) -> None:
    assert parse_amount_cents(f"{cents / 100:.2f}") == cents


@pytest.mark.parametrize("bad", ["NaN", "inf", "-inf", "abc", "", None])
def test_parse_amount_cents_rejects_invalid(bad: object) -> None:
    with pytest.raises(RuntimeError):
        parse_amount_cents(bad)


@given(
    entries=st.lists(
        st.tuples(
            st.integers(min_value=1, max_value=5),
            st.integers(min_value=1, max_value=50),
        ),
        min_size=1,
        max_size=25,
    )
)
def test_index_journals_preserves_multipage_group_union(
    entries: list[tuple[int, int]]
) -> None:
    # Build one group entry per (group_id, jid) pair simulating a group spanning pages.
    groups = [
        {
            "id": str(gid),
            "attributes": {
                "transactions": [
                    {
                        "transaction_journal_id": str(jid),
                        "type": "withdrawal",
                        "source_id": "1",
                        "destination_id": "2",
                    }
                ]
            },
        }
        for gid, jid in entries
    ]
    rows = index_journals(groups, require_direction=True)
    expected_by_jid = {jid: gid for gid, jid in entries}
    assert {jid: gid for jid, (gid, _) in rows.items()} == expected_by_jid


@given(missing_field=st.sampled_from(["type", "source_id", "destination_id"]))
def test_index_journals_require_direction_rejects_incomplete_rows(
    missing_field: str,
) -> None:
    split = {
        "transaction_journal_id": "10",
        "type": "withdrawal",
        "source_id": "1",
        "destination_id": "2",
    }
    del split[missing_field]
    groups = [{"id": "1", "attributes": {"transactions": [split]}}]
    with pytest.raises(RuntimeError):
        index_journals(groups, require_direction=True)

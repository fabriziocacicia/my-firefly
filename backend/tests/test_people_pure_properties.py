import re

from fastapi import HTTPException
from hypothesis import given, strategies as st
import pytest

from app.models.person import PersonAccountType
from app.services.people import (
    clean_display_name,
    clean_optional_notes,
    extract_person_candidate_name,
    normalize_currency_code,
    normalize_person_name,
)


@given(name=st.text(max_size=50))
def test_normalize_person_name_idempotent(name: str) -> None:
    norm = normalize_person_name(name)
    assert normalize_person_name(norm) == norm
    assert norm == norm.lower()
    assert norm == norm.strip()
    assert "  " not in norm


@given(name=st.text(max_size=50))
def test_clean_display_name_invariants(name: str) -> None:
    if not name.strip():
        with pytest.raises(HTTPException) as exc_info:
            clean_display_name(name)
        assert exc_info.value.status_code == 400
        return
    cleaned = clean_display_name(name)
    assert clean_display_name(cleaned) == cleaned
    assert cleaned == cleaned.strip()
    assert "  " not in cleaned


@given(notes=st.one_of(st.none(), st.text(max_size=50)))
def test_clean_optional_notes_invariants(notes: str | None) -> None:
    cleaned = clean_optional_notes(notes)
    if notes is None or notes.strip() == "":
        assert cleaned is None
    else:
        assert cleaned == notes.strip()
        assert clean_optional_notes(cleaned) == cleaned


@given(
    raw=st.one_of(st.none(), st.text(max_size=10)),
    default=st.sampled_from(["", "   ", "eur", "usd", "GBP"]),
)
def test_normalize_currency_code_invariants(raw: str | None, default: str) -> None:
    code = normalize_currency_code(raw, default_currency=default)
    assert code != ""
    assert code == code.strip().upper()
    if raw and raw.strip():
        assert code == raw.strip().upper()
    elif default and default.strip():
        assert code == default.strip().upper()
    else:
        assert code == "EUR"


@given(
    raw=st.text(max_size=40),
    account_type=st.sampled_from(list(PersonAccountType)),
    currency=st.one_of(st.none(), st.sampled_from(["EUR", "USD", "PLN", "gbp"])),
)
def test_extract_person_candidate_name_never_returns_blank(
    raw: str, account_type: PersonAccountType, currency: str | None
) -> None:
    candidate = extract_person_candidate_name(raw, account_type, currency)
    if candidate is not None:
        assert candidate != ""
        assert candidate == candidate.strip(" :-")
    if account_type == PersonAccountType.LIABILITY and not re.match(
        r"^iou(?::|\s)", raw.strip(), re.IGNORECASE
    ):
        assert candidate is None
    if account_type == PersonAccountType.REVENUE and not re.match(
        r"^margins(?::|\s)", raw.strip(), re.IGNORECASE
    ):
        assert candidate is None


@given(
    person=st.text(alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", min_size=1, max_size=15),
    sep=st.sampled_from([": ", " "]),
    currency=st.sampled_from(["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"]),
)
def test_extract_person_candidate_name_strips_prefix_and_currency(
    person: str, sep: str, currency: str
) -> None:
    assert (
        extract_person_candidate_name(f"IOU{sep}{person} {currency}", PersonAccountType.LIABILITY, currency)
        == person
    )
    assert (
        extract_person_candidate_name(f"Margins{sep}{person} {currency}", PersonAccountType.REVENUE, currency)
        == person
    )
    assert (
        extract_person_candidate_name(f"{person} {currency}", PersonAccountType.EXPENSE, currency)
        == person
    )

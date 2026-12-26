import json

from hypothesis import given, strategies as st

from app.services.firefly_backlog import (
    chunked,
    matches_category_filter,
    parse_split_tags,
    resolve_hint,
)


@given(
    items=st.lists(st.integers(), max_size=120),
    size=st.integers(min_value=1, max_value=50),
)
def test_chunked_concatenation_and_size_bounds(items: list[int], size: int) -> None:
    chunks = chunked(items, size=size)
    if not items:
        assert chunks == []
        return
    assert [x for chunk in chunks for x in chunk] == items
    assert all(1 <= len(chunk) <= size for chunk in chunks)
    assert all(len(chunk) == size for chunk in chunks[:-1])


@given(raw=st.one_of(st.none(), st.text(max_size=100)))
def test_parse_split_tags_fuzz_crash_free(raw: str | None) -> None:
    result = parse_split_tags(raw)
    assert isinstance(result, list)
    assert all(isinstance(t, str) and t == t.strip() and t != "" for t in result)


@given(
    payload=st.recursive(
        st.one_of(
            st.none(),
            st.booleans(),
            st.integers(min_value=-1000, max_value=1000),
            st.text(max_size=20),
        ),
        lambda children: st.one_of(
            st.lists(children, max_size=6),
            st.dictionaries(st.text(max_size=10), children, max_size=5),
        ),
        max_leaves=10,
    )
)
def test_parse_split_tags_arbitrary_json_safe(payload: object) -> None:
    result = parse_split_tags(json.dumps(payload))
    assert isinstance(result, list)
    assert all(isinstance(t, str) and t == t.strip() and t != "" for t in result)


@given(tags=st.lists(st.text(max_size=20), max_size=15))
def test_parse_split_tags_round_trip_string_list(tags: list[str]) -> None:
    expected = [t.strip() for t in tags if t.strip()]
    assert parse_split_tags(json.dumps(tags)) == expected


@given(
    has_store=st.booleans(),
    has_chain=st.booleans(),
    has_global=st.booleans(),
    has_canonical=st.booleans(),
    norm_desc=st.text(min_size=1, max_size=20),
)
def test_resolve_hint_strict_scope_precedence(
    has_store: bool,
    has_chain: bool,
    has_global: bool,
    has_canonical: bool,
    norm_desc: str,
) -> None:
    scoped: dict[tuple[str, str], tuple[int, str]] = {}
    fallback: dict[str, tuple[int, str]] = {}
    if has_store:
        scoped[(norm_desc, "store:10")] = (1, "StoreProduct")
    if has_chain:
        scoped[(norm_desc, "chain:20")] = (2, "ChainProduct")
    if has_global:
        scoped[(norm_desc, "global")] = (3, "GlobalProduct")
    if has_canonical:
        fallback[norm_desc] = (4, "CanonicalProduct")

    result = resolve_hint(
        norm_desc,
        account_id=10,
        company_id=20,
        scoped_hints=scoped,
        fallback_hints=fallback,
    )

    if has_store:
        assert result == (1, "StoreProduct", "store")
    elif has_chain:
        assert result == (2, "ChainProduct", "chain")
    elif has_global:
        assert result == (3, "GlobalProduct", "global")
    elif has_canonical:
        assert result == (4, "CanonicalProduct", "canonical")
    else:
        assert result == (None, None, None)


@given(
    actual=st.one_of(st.none(), st.text(max_size=20)),
    requested=st.one_of(
        st.none(),
        st.just(""),
        st.just("__uncategorized__"),
        st.text(min_size=1, max_size=20),
    ),
)
def test_matches_category_filter_semantics(
    actual: str | None, requested: str | None
) -> None:
    result = matches_category_filter(actual, requested)
    if requested is None or requested == "":
        assert result is True
    elif requested == "__uncategorized__":
        assert result is (not actual)
    else:
        assert result is (actual == requested)

from hypothesis import given, strategies as st

from app.models.account_metadata import AccountMetadata, AccountRole
from app.models.company import Company, CompanyAccountLink
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.services.classification import (
    LOCAL_BUSINESS_ROLES,
    get_company_business_types,
    normalize_business_types,
    resolve_account_classification,
)

_TYPE_STR = st.one_of(st.none(), st.text(max_size=20))
_TYPE_LIST = st.lists(_TYPE_STR, max_size=12)


@given(types=_TYPE_LIST, exclude=_TYPE_LIST)
def test_normalize_business_types_idempotent_dedup_and_disjoint(
    types: list[str | None], exclude: list[str | None]
) -> None:
    cleaned = normalize_business_types(types, exclude=exclude)
    assert normalize_business_types(cleaned, exclude=exclude) == cleaned
    assert all(item == item.strip() and item != "" for item in cleaned)

    lowered = [item.lower() for item in cleaned]
    assert len(lowered) == len(set(lowered))

    excluded_lower = {
        item.strip().lower() for item in exclude if item and item.strip()
    }
    assert set(lowered).isdisjoint(excluded_lower)


@given(
    business_types=st.lists(st.text(max_size=15), max_size=10),
    default_category=st.one_of(st.none(), st.text(max_size=15)),
)
def test_get_company_business_types_fallback_and_normalization(
    business_types: list[str], default_category: str | None
) -> None:
    assert get_company_business_types(None) == []

    company = Company(
        id=1,
        name="Chain",
        business_types=business_types,
        default_category=default_category,
    )
    resolved = get_company_business_types(company)
    assert normalize_business_types(resolved) == resolved
    if business_types:
        assert resolved == normalize_business_types(business_types)
    elif default_category:
        assert resolved == normalize_business_types([default_category])
    else:
        assert resolved == []


@given(
    has_meta=st.booleans(),
    role=st.sampled_from(list(AccountRole)),
    meta_types=st.lists(st.text(max_size=12), max_size=8),
    has_company=st.booleans(),
    company_types=st.lists(st.text(max_size=12), max_size=8),
    has_link=st.booleans(),
    has_person_link=st.booleans(),
)
def test_resolve_account_classification_invariants(
    has_meta: bool,
    role: AccountRole,
    meta_types: list[str],
    has_company: bool,
    company_types: list[str],
    has_link: bool,
    has_person_link: bool,
) -> None:
    company = (
        Company(id=7, name="TestChain", business_types=company_types)
        if has_company
        else None
    )
    person = Person(id=9, display_name="Alice", normalized_name="alice")
    meta = (
        AccountMetadata(
            firefly_account_id=100,
            role=role,
            category="Groceries",
            business_types=meta_types,
            company_id=company.id if company else None,
            company=company,
        )
        if has_meta
        else None
    )
    link = (
        CompanyAccountLink(
            firefly_account_id=100,
            company_id=7,
            company=company,
        )
        if has_link and company is not None
        else None
    )
    person_link = (
        PersonAccountLink(
            firefly_account_id=100,
            person_id=9,
            account_type=PersonAccountType.EXPENSE,
            currency_code="EUR",
            person=person,
        )
        if has_person_link
        else None
    )

    resolved = resolve_account_classification(
        meta=meta,
        link=link,
        company_override=company if (has_meta and has_company) else None,
        person_link=person_link,
        person_override=person if has_person_link else None,
    )

    assert resolved.is_inherited_category is False
    assert (
        resolved.effective_business_types
        == resolved.inherited_business_types + resolved.business_types
    )

    inherited_lower = {t.lower() for t in resolved.inherited_business_types}
    local_lower = {t.lower() for t in resolved.business_types}
    assert inherited_lower.isdisjoint(local_lower)

    eff_lower = [t.lower() for t in resolved.effective_business_types]
    assert len(eff_lower) == len(set(eff_lower))
    assert all(t == t.strip() and t != "" for t in resolved.effective_business_types)

    if resolved.role != AccountRole.CHAIN and resolved.role not in LOCAL_BUSINESS_ROLES:
        assert resolved.effective_business_types == []

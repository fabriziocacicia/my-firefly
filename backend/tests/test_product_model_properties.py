from hypothesis import given, strategies as st
from pydantic import ValidationError
import pytest

from app.models.brand import Brand
from app.models.product import (
    Product,
    ProductCreate,
    build_alias_scope_key,
    format_firefly_description,
)


@given(
    company_id=st.one_of(st.none(), st.integers(min_value=1, max_value=10_000)),
    account_id=st.one_of(st.none(), st.integers(min_value=1, max_value=10_000)),
)
def test_build_alias_scope_key_precedence(
    company_id: int | None, account_id: int | None
) -> None:
    key = build_alias_scope_key(company_id=company_id, firefly_account_id=account_id)
    if account_id is not None:
        assert key == f"store:{account_id}"
    elif company_id is not None:
        assert key == f"chain:{company_id}"
    else:
        assert key == "global"


@given(ws=st.text(alphabet=" \t\n\r", max_size=10))
def test_product_create_rejects_blank_names(ws: str) -> None:
    with pytest.raises(ValidationError):
        ProductCreate(name=ws)


@given(
    sale_mode=st.sampled_from(["packaged", "loose_weight"]),
    pack_count=st.integers(min_value=1, max_value=24),
    unit_size=st.one_of(
        st.none(),
        st.floats(min_value=0.01, max_value=10_000.0, allow_nan=False, allow_infinity=False),
    ),
    package_size=st.one_of(
        st.none(),
        st.floats(min_value=0.01, max_value=10_000.0, allow_nan=False, allow_infinity=False),
    ),
    default_unit=st.sampled_from(["g", "kg", "ml", "l", "pcs"]),
)
def test_product_create_packaging_sync(
    sale_mode: str,
    pack_count: int,
    unit_size: float | None,
    package_size: float | None,
    default_unit: str,
) -> None:
    model = ProductCreate(
        name="Pasta",
        sale_mode=sale_mode,
        pack_count=pack_count,
        unit_size=unit_size,
        package_size=package_size,
        default_unit=default_unit,
    )
    if sale_mode == "loose_weight":
        assert model.pack_count == 1
        assert model.unit_size == 1.0
        assert model.package_size == 1.0
    elif unit_size is not None:
        assert model.package_size == round(pack_count * unit_size, 6)
    elif package_size is not None:
        assert model.unit_size == round(package_size / pack_count, 6)
    else:
        assert model.unit_size == 1.0
        assert model.package_size == float(pack_count)


@given(
    name=st.text(alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", min_size=1, max_size=20),
    pad_name=st.text(alphabet=" ", max_size=3),
    brand_name=st.one_of(
        st.none(),
        st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", max_size=15).filter(
            lambda s: "  " not in s
        ),
    ),
    sale_mode=st.sampled_from(["packaged", "loose_weight"]),
    pack_count=st.integers(min_value=1, max_value=12),
    unit_size=st.floats(min_value=0.1, max_value=2000.0, allow_nan=False, allow_infinity=False),
    default_unit=st.sampled_from(["g", "kg", "ml", "l", "pcs"]),
)
def test_format_firefly_description_spacing_and_tokens(
    name: str,
    pad_name: str,
    brand_name: str | None,
    sale_mode: str,
    pack_count: int,
    unit_size: float,
    default_unit: str,
) -> None:
    brand = Brand(id=1, name=brand_name) if brand_name is not None else None
    product = Product(
        id=1,
        name=f"{pad_name}{name}{pad_name}",
        brand=brand,
        sale_mode=sale_mode,
        pack_count=pack_count,
        unit_size=unit_size,
        package_size=pack_count * unit_size,
        default_unit=default_unit,
    )
    desc = format_firefly_description(product)
    assert desc != ""
    assert desc == desc.strip()
    assert "  " not in desc
    assert desc.startswith(name)
    if brand_name and brand_name.strip():
        assert brand_name.strip() in desc
    if sale_mode == "loose_weight":
        expected = name if not (brand_name and brand_name.strip()) else f"{name} {brand_name.strip()}"
        assert desc == expected

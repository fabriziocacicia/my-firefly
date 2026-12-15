"""Add person and person_account_link tables with multi-currency uniqueness."""

import sqlalchemy as sa
from alembic import op

revision = "0022_people_and_account_links"
down_revision = "0021_unique_music_store_provider"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "person" not in tables:
        op.create_table(
            "person",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column("display_name", sa.String(), nullable=False),
            sa.Column("normalized_name", sa.String(), nullable=False),
            sa.Column("notes", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        )
    person_indexes = {idx["name"] for idx in inspector.get_indexes("person")}
    if "ix_person_normalized_name" not in person_indexes:
        op.create_index(
            "ix_person_normalized_name",
            "person",
            ["normalized_name"],
            unique=True,
        )

    if "person_account_link" not in tables:
        op.create_table(
            "person_account_link",
            sa.Column("firefly_account_id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column(
                "person_id",
                sa.Integer(),
                sa.ForeignKey("person.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("account_type", sa.String(length=16), nullable=False),
            sa.Column("currency_code", sa.String(length=16), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        )
    link_indexes = {idx["name"] for idx in inspector.get_indexes("person_account_link")}
    if "ix_person_account_link_person_id" not in link_indexes:
        op.create_index(
            "ix_person_account_link_person_id",
            "person_account_link",
            ["person_id"],
            unique=False,
        )
    if "ix_person_account_link_account_type" not in link_indexes:
        op.create_index(
            "ix_person_account_link_account_type",
            "person_account_link",
            ["account_type"],
            unique=False,
        )
    if "uq_person_account_link_type_currency" not in link_indexes:
        op.create_index(
            "uq_person_account_link_type_currency",
            "person_account_link",
            ["person_id", "account_type", "currency_code"],
            unique=True,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "person_account_link" in tables:
        op.drop_table("person_account_link")
    if "person" in tables:
        op.drop_table("person")

"""Add shared_subscription and shared_subscription_member tables."""

import sqlalchemy as sa
from alembic import op

revision = "0023_shared_subscriptions"
down_revision = "0022_people_and_account_links"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "shared_subscription" not in tables:
        op.create_table(
            "shared_subscription",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column("slug", sa.String(length=32), nullable=False),
            sa.Column("display_name", sa.String(length=64), nullable=False),
            sa.Column("title_template", sa.String(length=128), nullable=False),
            sa.Column("default_month_offset", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("supports_mixed_credit", sa.Boolean(), nullable=False, server_default=sa.text("0")),
            sa.Column("currency_code", sa.String(length=16), nullable=False, server_default="EUR"),
            sa.Column("total_amount_cents", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("self_weight", sa.Integer(), nullable=False, server_default="1"),
            sa.Column(
                "default_rounding_target_person_id",
                sa.Integer(),
                sa.ForeignKey("person.id", ondelete="SET NULL"),
                nullable=True,
            ),
            sa.Column("personal_expense_account_id", sa.Integer(), nullable=True),
            sa.Column("bill_id", sa.Integer(), nullable=True),
            sa.Column("credit_asset_account_id", sa.Integer(), nullable=True),
            sa.Column("last_fallback_asset_account_id", sa.Integer(), nullable=True),
            sa.Column("personal_category_name", sa.String(length=128), nullable=True),
            sa.Column("member_category_name", sa.String(length=128), nullable=True),
            sa.Column("personal_tags", sa.Text(), nullable=False, server_default="[]"),
            sa.Column("member_tags", sa.Text(), nullable=False, server_default="[]"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        )
    sub_indexes = {idx["name"] for idx in inspector.get_indexes("shared_subscription")}
    if "ix_shared_subscription_slug" not in sub_indexes:
        op.create_index(
            "ix_shared_subscription_slug",
            "shared_subscription",
            ["slug"],
            unique=True,
        )

    if "shared_subscription_member" not in tables:
        op.create_table(
            "shared_subscription_member",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column(
                "subscription_id",
                sa.Integer(),
                sa.ForeignKey("shared_subscription.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column(
                "person_id",
                sa.Integer(),
                sa.ForeignKey("person.id", ondelete="RESTRICT"),
                nullable=False,
            ),
            sa.Column("weight", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        )
    member_indexes = {idx["name"] for idx in inspector.get_indexes("shared_subscription_member")}
    if "ix_shared_subscription_member_subscription_id" not in member_indexes:
        op.create_index(
            "ix_shared_subscription_member_subscription_id",
            "shared_subscription_member",
            ["subscription_id"],
            unique=False,
        )
    if "ix_shared_subscription_member_person_id" not in member_indexes:
        op.create_index(
            "ix_shared_subscription_member_person_id",
            "shared_subscription_member",
            ["person_id"],
            unique=False,
        )
    if "uq_shared_subscription_member_sub_person" not in member_indexes:
        op.create_index(
            "uq_shared_subscription_member_sub_person",
            "shared_subscription_member",
            ["subscription_id", "person_id"],
            unique=True,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "shared_subscription_member" in tables:
        op.drop_table("shared_subscription_member")
    if "shared_subscription" in tables:
        op.drop_table("shared_subscription")

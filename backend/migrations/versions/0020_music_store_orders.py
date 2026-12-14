"""Add music_store_provider classification and music_order/music_order_track tables."""

import sqlalchemy as sa
from alembic import op

revision = "0020_music_store_orders"
down_revision = "0019_receipt_item_sale_mode"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "account_metadata" in tables:
        meta_cols = {c["name"] for c in inspector.get_columns("account_metadata")}
        if "music_store_provider" not in meta_cols:
            op.add_column(
                "account_metadata",
                sa.Column("music_store_provider", sa.String(), nullable=True),
            )
        meta_indexes = {idx["name"] for idx in inspector.get_indexes("account_metadata")}
        if "ix_account_metadata_music_store_provider" not in meta_indexes:
            op.create_index(
                "ix_account_metadata_music_store_provider",
                "account_metadata",
                ["music_store_provider"],
                unique=False,
            )

    if "music_order" not in tables:
        op.create_table(
            "music_order",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column("firefly_transaction_id", sa.Integer(), nullable=False),
            sa.Column("store_account_id", sa.Integer(), nullable=False),
            sa.Column("store_provider", sa.String(), nullable=False),
            sa.Column("source_account_id", sa.Integer(), nullable=True),
            sa.Column("source_account_name", sa.String(), nullable=True),
            sa.Column("purchase_date", sa.Date(), nullable=False),
            sa.Column("purchase_time", sa.String(), nullable=True),
            sa.Column("group_title", sa.String(), nullable=True),
            sa.Column("total_cents", sa.Integer(), nullable=False),
            sa.Column("external_order_id", sa.String(), nullable=True),
            sa.Column("origin", sa.String(), nullable=False),
            sa.Column("is_excluded", sa.Boolean(), nullable=False),
            sa.Column("notes", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
        )
        op.create_index(
            "ix_music_order_firefly_transaction_id",
            "music_order",
            ["firefly_transaction_id"],
            unique=True,
        )
        op.create_index(
            "ix_music_order_store_account_id",
            "music_order",
            ["store_account_id"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_store_provider",
            "music_order",
            ["store_provider"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_purchase_date",
            "music_order",
            ["purchase_date"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_external_order_id",
            "music_order",
            ["external_order_id"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_origin",
            "music_order",
            ["origin"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_is_excluded",
            "music_order",
            ["is_excluded"],
            unique=False,
        )

    if "music_order_track" not in tables:
        op.create_table(
            "music_order_track",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column(
                "music_order_id",
                sa.Integer(),
                sa.ForeignKey("music_order.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("transaction_journal_id", sa.Integer(), nullable=True),
            sa.Column("position", sa.Integer(), nullable=False),
            sa.Column("track_name", sa.String(), nullable=False),
            sa.Column("artist", sa.String(), nullable=True),
            sa.Column("title", sa.String(), nullable=True),
            sa.Column("audio_format", sa.String(), nullable=True),
            sa.Column("item_kind", sa.String(), nullable=False),
            sa.Column("amount_cents", sa.Integer(), nullable=False),
        )
        op.create_index(
            "ix_music_order_track_music_order_id",
            "music_order_track",
            ["music_order_id"],
            unique=False,
        )
        op.create_index(
            "ix_music_order_track_transaction_journal_id",
            "music_order_track",
            ["transaction_journal_id"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "music_order_track" in tables:
        op.drop_table("music_order_track")
    if "music_order" in tables:
        op.drop_table("music_order")
    if "account_metadata" in tables:
        meta_cols = {c["name"] for c in inspector.get_columns("account_metadata")}
        meta_indexes = {idx["name"] for idx in inspector.get_indexes("account_metadata")}
        with op.batch_alter_table("account_metadata") as batch:
            if "ix_account_metadata_music_store_provider" in meta_indexes:
                batch.drop_index("ix_account_metadata_music_store_provider")
            if "music_store_provider" in meta_cols:
                batch.drop_column("music_store_provider")

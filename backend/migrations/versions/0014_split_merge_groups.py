"""split_merge_groups

Revision ID: 0014_split_merge_groups
Revises: 0013_add_receipt_group_title
Create Date: 2026-11-30 12:15:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0014_split_merge_groups"
down_revision: Union[str, None] = "0013_add_receipt_group_title"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "split_merge_group" not in tables:
        op.create_table(
            "split_merge_group",
            sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
            sa.Column(
                "product_id",
                sa.Integer(),
                sa.ForeignKey("product.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
        op.create_index(
            "ix_split_merge_group_product_id",
            "split_merge_group",
            ["product_id"],
            unique=False,
        )

    if "firefly_synced_split" in tables:
        split_cols = {c["name"] for c in inspector.get_columns("firefly_synced_split")}
        needs_tx_time = "tx_time" not in split_cols
        needs_merge_group_id = "merge_group_id" not in split_cols
        if needs_tx_time or needs_merge_group_id:
            with op.batch_alter_table("firefly_synced_split", schema=None) as batch_op:
                if needs_tx_time:
                    batch_op.add_column(sa.Column("tx_time", sa.String(length=16), nullable=True))
                if needs_merge_group_id:
                    batch_op.add_column(sa.Column("merge_group_id", sa.Integer(), nullable=True))
                    batch_op.create_foreign_key(
                        "fk_firefly_synced_split_merge_group_id",
                        "split_merge_group",
                        ["merge_group_id"],
                        ["id"],
                        ondelete="SET NULL",
                    )

        split_indexes = {
            idx["name"] for idx in sa.inspect(bind).get_indexes("firefly_synced_split")
        }
        if "ix_firefly_synced_split_merge_group_id" not in split_indexes:
            op.create_index(
                "ix_firefly_synced_split_merge_group_id",
                "firefly_synced_split",
                ["merge_group_id"],
                unique=False,
            )

    if "pricerecord" in tables:
        price_cols = {c["name"] for c in inspector.get_columns("pricerecord")}
        needs_merged_into = "merged_into_group_id" not in price_cols
        needs_merge_group = "merge_group_id" not in price_cols
        if needs_merged_into or needs_merge_group:
            with op.batch_alter_table("pricerecord", schema=None) as batch_op:
                if needs_merged_into:
                    batch_op.add_column(
                        sa.Column("merged_into_group_id", sa.Integer(), nullable=True)
                    )
                    batch_op.create_foreign_key(
                        "fk_pricerecord_merged_into_group_id",
                        "split_merge_group",
                        ["merged_into_group_id"],
                        ["id"],
                        ondelete="SET NULL",
                    )
                if needs_merge_group:
                    batch_op.add_column(
                        sa.Column("merge_group_id", sa.Integer(), nullable=True)
                    )
                    batch_op.create_foreign_key(
                        "fk_pricerecord_merge_group_id",
                        "split_merge_group",
                        ["merge_group_id"],
                        ["id"],
                        ondelete="CASCADE",
                    )

        price_indexes = {idx["name"] for idx in sa.inspect(bind).get_indexes("pricerecord")}
        if "ix_pricerecord_merged_into_group_id" not in price_indexes:
            op.create_index(
                "ix_pricerecord_merged_into_group_id",
                "pricerecord",
                ["merged_into_group_id"],
                unique=False,
            )
        if "ix_pricerecord_merge_group_id" not in price_indexes:
            op.create_index(
                "ix_pricerecord_merge_group_id",
                "pricerecord",
                ["merge_group_id"],
                unique=True,
            )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "pricerecord" in tables:
        price_cols = {c["name"] for c in inspector.get_columns("pricerecord")}
        price_indexes = {idx["name"] for idx in inspector.get_indexes("pricerecord")}
        if "ix_pricerecord_merge_group_id" in price_indexes:
            op.drop_index("ix_pricerecord_merge_group_id", table_name="pricerecord")
        if "ix_pricerecord_merged_into_group_id" in price_indexes:
            op.drop_index("ix_pricerecord_merged_into_group_id", table_name="pricerecord")
        if "merge_group_id" in price_cols or "merged_into_group_id" in price_cols:
            with op.batch_alter_table("pricerecord", schema=None) as batch_op:
                if "merge_group_id" in price_cols:
                    batch_op.drop_column("merge_group_id")
                if "merged_into_group_id" in price_cols:
                    batch_op.drop_column("merged_into_group_id")

    if "firefly_synced_split" in tables:
        split_cols = {c["name"] for c in inspector.get_columns("firefly_synced_split")}
        split_indexes = {idx["name"] for idx in inspector.get_indexes("firefly_synced_split")}
        if "ix_firefly_synced_split_merge_group_id" in split_indexes:
            op.drop_index("ix_firefly_synced_split_merge_group_id", table_name="firefly_synced_split")
        if "merge_group_id" in split_cols or "tx_time" in split_cols:
            with op.batch_alter_table("firefly_synced_split", schema=None) as batch_op:
                if "merge_group_id" in split_cols:
                    batch_op.drop_column("merge_group_id")
                if "tx_time" in split_cols:
                    batch_op.drop_column("tx_time")

    if "split_merge_group" in tables:
        group_indexes = {idx["name"] for idx in inspector.get_indexes("split_merge_group")}
        if "ix_split_merge_group_product_id" in group_indexes:
            op.drop_index("ix_split_merge_group_product_id", table_name="split_merge_group")
        op.drop_table("split_merge_group")

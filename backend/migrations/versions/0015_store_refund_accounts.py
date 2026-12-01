"""store_refund_accounts

Revision ID: 0015_store_refund_accounts
Revises: 0014_split_merge_groups
Create Date: 2026-12-01 16:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0015_store_refund_accounts"
down_revision: Union[str, None] = "0014_split_merge_groups"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "refund_account_mapping" not in tables:
        op.create_table(
            "refund_account_mapping",
            sa.Column("liability_account_id", sa.Integer(), nullable=False),
            sa.Column("store_account_id", sa.Integer(), nullable=False),
            sa.Column(
                "history_status",
                sa.String(length=16),
                nullable=False,
                server_default="pending",
            ),
            sa.Column("history_error", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(), nullable=False, server_default=sa.func.now()),
            sa.PrimaryKeyConstraint("liability_account_id"),
        )
        op.create_index(
            "ix_refund_account_mapping_store_account_id",
            "refund_account_mapping",
            ["store_account_id"],
            unique=False,
        )

    if "firefly_synced_split" in tables:
        split_cols = {c["name"] for c in inspector.get_columns("firefly_synced_split")}
        if "firefly_source_account_id" not in split_cols:
            with op.batch_alter_table("firefly_synced_split", schema=None) as batch_op:
                batch_op.add_column(
                    sa.Column("firefly_source_account_id", sa.Integer(), nullable=True)
                )
        split_indexes = {
            idx["name"] for idx in sa.inspect(bind).get_indexes("firefly_synced_split")
        }
        if "ix_firefly_synced_split_firefly_source_account_id" not in split_indexes:
            op.create_index(
                "ix_firefly_synced_split_firefly_source_account_id",
                "firefly_synced_split",
                ["firefly_source_account_id"],
                unique=False,
            )

    if "firefly_sync_state" in tables:
        state_cols = {c["name"] for c in inspector.get_columns("firefly_sync_state")}
        if "modification_scan_started_at" not in state_cols:
            with op.batch_alter_table("firefly_sync_state", schema=None) as batch_op:
                batch_op.add_column(
                    sa.Column("modification_scan_started_at", sa.DateTime(), nullable=True)
                )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "firefly_sync_state" in tables:
        state_cols = {c["name"] for c in inspector.get_columns("firefly_sync_state")}
        if "modification_scan_started_at" in state_cols:
            with op.batch_alter_table("firefly_sync_state", schema=None) as batch_op:
                batch_op.drop_column("modification_scan_started_at")

    if "firefly_synced_split" in tables:
        split_cols = {c["name"] for c in inspector.get_columns("firefly_synced_split")}
        split_indexes = {idx["name"] for idx in inspector.get_indexes("firefly_synced_split")}
        if "ix_firefly_synced_split_firefly_source_account_id" in split_indexes:
            op.drop_index(
                "ix_firefly_synced_split_firefly_source_account_id",
                table_name="firefly_synced_split",
            )
        if "firefly_source_account_id" in split_cols:
            with op.batch_alter_table("firefly_synced_split", schema=None) as batch_op:
                batch_op.drop_column("firefly_source_account_id")

    if "refund_account_mapping" in tables:
        mapping_indexes = {idx["name"] for idx in inspector.get_indexes("refund_account_mapping")}
        if "ix_refund_account_mapping_store_account_id" in mapping_indexes:
            op.drop_index(
                "ix_refund_account_mapping_store_account_id",
                table_name="refund_account_mapping",
            )
        op.drop_table("refund_account_mapping")

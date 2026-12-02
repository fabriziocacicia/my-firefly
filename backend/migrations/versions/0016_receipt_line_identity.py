"""receipt_line_identity

Revision ID: 0016_receipt_line_identity
Revises: 0015_store_refund_accounts
Create Date: 2026-12-03 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0016_receipt_line_identity"
down_revision: Union[str, None] = "0015_store_refund_accounts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "pricerecord" in tables:
        price_cols = {c["name"] for c in inspector.get_columns("pricerecord")}
        if "receipt_item_id" not in price_cols:
            with op.batch_alter_table("pricerecord", schema=None) as batch_op:
                batch_op.add_column(sa.Column("receipt_item_id", sa.Integer(), nullable=True))
                batch_op.create_foreign_key(
                    "fk_pricerecord_receipt_item_id",
                    "receiptitem",
                    ["receipt_item_id"],
                    ["id"],
                )
        price_indexes = {idx["name"] for idx in sa.inspect(bind).get_indexes("pricerecord")}
        if "ix_pricerecord_receipt_item_id" not in price_indexes:
            op.create_index(
                "ix_pricerecord_receipt_item_id",
                "pricerecord",
                ["receipt_item_id"],
                unique=True,
            )

    if "receipt_item_journal" not in tables:
        op.create_table(
            "receipt_item_journal",
            sa.Column("transaction_journal_id", sa.Integer(), autoincrement=False, nullable=False),
            sa.Column(
                "receipt_item_id",
                sa.Integer(),
                sa.ForeignKey("receiptitem.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("firefly_transaction_id", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.PrimaryKeyConstraint("transaction_journal_id"),
        )
        op.create_index(
            "ix_receipt_item_journal_receipt_item_id",
            "receipt_item_journal",
            ["receipt_item_id"],
            unique=False,
        )
        op.create_index(
            "ix_receipt_item_journal_firefly_transaction_id",
            "receipt_item_journal",
            ["firefly_transaction_id"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "receipt_item_journal" in tables:
        journal_indexes = {idx["name"] for idx in inspector.get_indexes("receipt_item_journal")}
        for index_name in (
            "ix_receipt_item_journal_firefly_transaction_id",
            "ix_receipt_item_journal_receipt_item_id",
        ):
            if index_name in journal_indexes:
                op.drop_index(index_name, table_name="receipt_item_journal")
        op.drop_table("receipt_item_journal")

    if "pricerecord" in tables:
        price_cols = {c["name"] for c in inspector.get_columns("pricerecord")}
        price_indexes = {idx["name"] for idx in inspector.get_indexes("pricerecord")}
        if "ix_pricerecord_receipt_item_id" in price_indexes:
            op.drop_index("ix_pricerecord_receipt_item_id", table_name="pricerecord")
        if "receipt_item_id" in price_cols:
            with op.batch_alter_table("pricerecord", schema=None) as batch_op:
                batch_op.drop_column("receipt_item_id")

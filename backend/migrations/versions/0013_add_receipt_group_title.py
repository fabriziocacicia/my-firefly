"""add_receipt_group_title

Revision ID: 0013_add_receipt_group_title
Revises: 0012_granular_split_pricing_and_scoped_aliases
Create Date: 2026-11-29 22:45:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0013_add_receipt_group_title"
down_revision: Union[str, None] = "0012_granular_split_pricing_and_scoped_aliases"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "receipt" not in inspector.get_table_names():
        return
    receipt_cols = {c["name"] for c in inspector.get_columns("receipt")}
    if "group_title" not in receipt_cols:
        with op.batch_alter_table("receipt", schema=None) as batch_op:
            batch_op.add_column(sa.Column("group_title", sa.String(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "receipt" not in inspector.get_table_names():
        return
    receipt_cols = {c["name"] for c in inspector.get_columns("receipt")}
    if "group_title" in receipt_cols:
        with op.batch_alter_table("receipt", schema=None) as batch_op:
            batch_op.drop_column("group_title")

"""Remember the user's answers to partial refunds and partial returns."""

import sqlalchemy as sa
from alembic import op

revision = "0018_partial_refund_decision"
down_revision = "0017_retired_receipt_push"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if not sa.inspect(op.get_bind()).has_table("partial_refund_decision"):
        op.create_table(
            "partial_refund_decision",
            sa.Column("transaction_journal_id", sa.Integer(), primary_key=True, autoincrement=False),
            sa.Column("firefly_transaction_id", sa.Integer(), nullable=False),
            sa.Column("kind", sa.String(), nullable=False),
            sa.Column("receipt_item_id", sa.Integer(), sa.ForeignKey("receiptitem.id", ondelete="CASCADE"),
                      nullable=True),
            sa.Column("purchase_journal_id", sa.Integer(), nullable=True),
            sa.Column("basis", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("partial_refund_decision")

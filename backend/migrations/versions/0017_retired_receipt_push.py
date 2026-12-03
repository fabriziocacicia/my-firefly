"""Keep receipt push evidence: expected split counts and confirmed group deletions."""

import sqlalchemy as sa
from alembic import op

revision = "0017_retired_receipt_push"
down_revision = "0016_receipt_line_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "expected_line_journals" not in {col["name"] for col in inspector.get_columns("receipt_item_journal")}:
        op.add_column("receipt_item_journal", sa.Column("expected_line_journals", sa.Integer(), nullable=True))
    if not inspector.has_table("retired_receipt_push"):
        op.create_table(
            "retired_receipt_push",
            sa.Column("firefly_transaction_id", sa.Integer(), primary_key=True, autoincrement=False),
            sa.Column("receipt_id", sa.Integer(), sa.ForeignKey("receipt.id"), nullable=False),
        )


def downgrade() -> None:
    op.drop_table("retired_receipt_push")
    with op.batch_alter_table("receipt_item_journal") as batch:
        batch.drop_column("expected_line_journals")

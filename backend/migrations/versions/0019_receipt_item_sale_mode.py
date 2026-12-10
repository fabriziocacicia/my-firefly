"""Keep receipt payment layouts independent of later catalog sale-mode changes."""

import sqlalchemy as sa
from alembic import op

revision = "0019_receipt_item_sale_mode"
down_revision = "0018_partial_refund_decision"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "sale_mode" not in {col["name"] for col in sa.inspect(op.get_bind()).get_columns("receiptitem")}:
        op.add_column("receiptitem", sa.Column("sale_mode", sa.String(), nullable=False, server_default="packaged"))
        op.execute(sa.text(
            "UPDATE receiptitem SET sale_mode = "
            "(SELECT product.sale_mode FROM product WHERE product.id = receiptitem.product_id)"
        ))


def downgrade() -> None:
    with op.batch_alter_table("receiptitem") as batch:
        batch.drop_column("sale_mode")

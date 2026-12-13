"""Enforce 1-to-1 uniqueness on non-null account_metadata.music_store_provider."""

import sqlalchemy as sa
from alembic import op

revision = "0021_unique_music_store_provider"
down_revision = "0020_music_store_orders"
branch_labels = None
depends_on = None

INDEX_NAME = "uq_account_metadata_music_store_provider"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "account_metadata" not in inspector.get_table_names():
        return

    meta_indexes = {idx["name"] for idx in inspector.get_indexes("account_metadata")}
    if INDEX_NAME not in meta_indexes:
        op.create_index(
            INDEX_NAME,
            "account_metadata",
            ["music_store_provider"],
            unique=True,
            sqlite_where=sa.text("music_store_provider IS NOT NULL"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "account_metadata" not in inspector.get_table_names():
        return

    meta_indexes = {idx["name"] for idx in inspector.get_indexes("account_metadata")}
    if INDEX_NAME in meta_indexes:
        op.drop_index(INDEX_NAME, table_name="account_metadata")

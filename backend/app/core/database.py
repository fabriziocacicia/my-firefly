import logging
import sqlite3
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlmodel import SQLModel, create_engine, Session
from app.core.config import settings

# Handle sqlite relative path and thread checks
connect_args = {}
if settings.DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False}

engine = create_engine(
    settings.DATABASE_URL,
    echo=False,
    connect_args=connect_args
)


def configure_sqlite_pragmas(target_engine, foreign_keys: bool = True):
    @event.listens_for(target_engine, "connect")
    def _set_sqlite_pragma(dbapi_connection, connection_record):
        if isinstance(dbapi_connection, sqlite3.Connection):
            cursor = dbapi_connection.cursor()
            if foreign_keys:
                cursor.execute("PRAGMA foreign_keys = ON")
            else:
                cursor.execute("PRAGMA foreign_keys = OFF")
            cursor.execute("PRAGMA journal_mode = WAL")
            cursor.execute("PRAGMA busy_timeout = 5000")
            cursor.close()


configure_sqlite_pragmas(engine, foreign_keys=True)


def auto_migrate_sqlite_columns(target_engine=engine):
    """Ensure newly added columns exist in existing SQLite tables and clean up legacy category data."""
    if not str(target_engine.url).startswith("sqlite"):
        return
    import json
    with target_engine.connect() as conn:
        cursor = conn.connection.cursor()
        try:
            cursor.execute("PRAGMA table_info(company)")
            comp_cols = [row[1] for row in cursor.fetchall()]
            if comp_cols and "business_types" not in comp_cols:
                cursor.execute("ALTER TABLE company ADD COLUMN business_types TEXT DEFAULT '[]'")

            cursor.execute("PRAGMA table_info(account_metadata)")
            meta_cols = [row[1] for row in cursor.fetchall()]
            if meta_cols and "business_types" not in meta_cols:
                cursor.execute("ALTER TABLE account_metadata ADD COLUMN business_types TEXT DEFAULT '[]'")
            if meta_cols and "music_store_provider" not in meta_cols:
                cursor.execute("ALTER TABLE account_metadata ADD COLUMN music_store_provider TEXT")
                cursor.execute(
                    "CREATE INDEX IF NOT EXISTS ix_account_metadata_music_store_provider ON account_metadata (music_store_provider)"
                )
            if meta_cols:
                cursor.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_account_metadata_music_store_provider "
                    "ON account_metadata (music_store_provider) WHERE music_store_provider IS NOT NULL"
                )

            # Migrate company.default_category into business_types if empty, then clear default_category
            if comp_cols and "default_category" in comp_cols:
                cursor.execute(
                    "SELECT id, default_category, business_types FROM company WHERE default_category IS NOT NULL AND default_category != ''"
                )
                rows = cursor.fetchall()
                for cid, def_cat, btypes_raw in rows:
                    btypes = []
                    if btypes_raw:
                        try:
                            parsed = json.loads(btypes_raw)
                            if isinstance(parsed, list):
                                btypes = parsed
                        except Exception:
                            pass
                    if not btypes and def_cat and def_cat.strip():
                        btypes = [def_cat.strip()]
                    cursor.execute(
                        "UPDATE company SET default_category = NULL, business_types = ? WHERE id = ?",
                        (json.dumps(btypes), cid),
                    )

            # Clear legacy category tag on chain accounts
            if meta_cols and "role" in meta_cols and "category" in meta_cols:
                cursor.execute(
                    "UPDATE account_metadata SET category = NULL WHERE role = 'chain' AND category IS NOT NULL"
                )

            cursor.execute("PRAGMA table_info(receipt)")
            receipt_cols = [row[1] for row in cursor.fetchall()]
            if receipt_cols and "group_title" not in receipt_cols:
                cursor.execute("ALTER TABLE receipt ADD COLUMN group_title TEXT")

            cursor.execute(
                "CREATE TABLE IF NOT EXISTS split_merge_group ("
                "id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "product_id INTEGER NOT NULL REFERENCES product(id) ON DELETE CASCADE, "
                "created_at DATETIME NOT NULL)"
            )
            cursor.execute(
                "CREATE INDEX IF NOT EXISTS ix_split_merge_group_product_id ON split_merge_group (product_id)"
            )

            cursor.execute("PRAGMA table_info(firefly_synced_split)")
            synced_cols = [row[1] for row in cursor.fetchall()]
            if synced_cols:
                if "tx_time" not in synced_cols:
                    cursor.execute("ALTER TABLE firefly_synced_split ADD COLUMN tx_time TEXT")
                if "merge_group_id" not in synced_cols:
                    cursor.execute(
                        "ALTER TABLE firefly_synced_split ADD COLUMN merge_group_id INTEGER REFERENCES split_merge_group(id) ON DELETE SET NULL"
                    )
                cursor.execute(
                    "CREATE INDEX IF NOT EXISTS ix_firefly_synced_split_merge_group_id ON firefly_synced_split (merge_group_id)"
                )

            cursor.execute("PRAGMA table_info(pricerecord)")
            price_cols = [row[1] for row in cursor.fetchall()]
            if price_cols:
                if "merged_into_group_id" not in price_cols:
                    cursor.execute(
                        "ALTER TABLE pricerecord ADD COLUMN merged_into_group_id INTEGER REFERENCES split_merge_group(id) ON DELETE SET NULL"
                    )
                if "merge_group_id" not in price_cols:
                    cursor.execute(
                        "ALTER TABLE pricerecord ADD COLUMN merge_group_id INTEGER REFERENCES split_merge_group(id) ON DELETE CASCADE"
                    )
                cursor.execute(
                    "CREATE INDEX IF NOT EXISTS ix_pricerecord_merged_into_group_id ON pricerecord (merged_into_group_id)"
                )
                cursor.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS ix_pricerecord_merge_group_id ON pricerecord (merge_group_id)"
                )

            conn.connection.commit()
        except Exception as exc:
            logging.getLogger(__name__).warning(
                "auto_migrate_sqlite_columns failed: %s", exc
            )
        finally:
            cursor.close()


def create_db_and_tables(target_engine=engine):
    import app.models  # noqa: F401
    SQLModel.metadata.create_all(target_engine)
    auto_migrate_sqlite_columns(target_engine)


def get_session():
    with Session(engine) as session:
        yield session

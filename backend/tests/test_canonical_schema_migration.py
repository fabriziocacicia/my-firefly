import tempfile
import unittest
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from app.core.database import configure_sqlite_pragmas, create_db_and_tables


SPLIT_SNAPSHOT_SQL = (
    "SELECT transaction_journal_id, firefly_transaction_id, tx_type, tx_date, amount_cents, "
    "description, firefly_expense_account_id, linked_product_id, merge_group_id, is_ignored "
    "FROM firefly_synced_split ORDER BY transaction_journal_id"
)
PRICE_SNAPSHOT_SQL = (
    "SELECT id, product_id, firefly_account_id, paid_price, source_type, transaction_journal_id, "
    "merged_into_group_id, merge_group_id, verification_status FROM pricerecord ORDER BY id"
)
RECEIPT_SNAPSHOT_SQL = (
    "SELECT r.id, r.firefly_account_id, r.purchase_date, r.total_amount, r.firefly_transaction_id, "
    "i.id, i.product_id, i.quantity, i.paid_price, i.line_total "
    "FROM receipt r JOIN receiptitem i ON i.receipt_id = r.id ORDER BY i.id"
)


def _alembic_config(db_url: str) -> Config:
    backend_dir = Path(__file__).resolve().parents[1]
    cfg = Config(str(backend_dir / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend_dir / "migrations"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    return cfg


def _insert_refund_mapping(conn, liability_id: int, store_id: int) -> None:
    conn.execute(
        text(
            "INSERT INTO refund_account_mapping "
            "(liability_account_id, store_account_id, created_at, updated_at) "
            "VALUES (:liability_id, :store_id, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        ),
        {"liability_id": liability_id, "store_id": store_id},
    )


def _insert_legacy_receipt_with_identical_lines(conn) -> None:
    conn.execute(
        text(
            "INSERT INTO product (id, name, sale_mode, pack_count, unit_size, default_unit, package_size, created_at) "
            "VALUES (1, 'Yogurt', 'packaged', 1, 1.0, 'pcs', 1.0, CURRENT_TIMESTAMP)"
        )
    )
    conn.execute(
        text(
            "INSERT INTO receipt (id, firefly_account_id, purchase_date, total_amount, basket_discount, payment_mode, "
            "voucher_count, voucher_unit_value, firefly_transaction_id, created_at) "
            "VALUES (1, 77, '2026-10-01', 10.0, 0.0, 'single', 0, 5.16, 10, CURRENT_TIMESTAMP)"
        )
    )
    conn.execute(
        text(
            "INSERT INTO receiptitem (id, receipt_id, product_id, quantity, unit, package_size, paid_price, "
            "regular_price, is_discount, line_total) VALUES "
            "(1, 1, 1, 1.0, 'pcs', 1.0, 5.0, 5.0, 0, 5.0), "
            "(2, 1, 1, 1.0, 'pcs', 1.0, 5.0, 5.0, 0, 5.0)"
        )
    )


class CanonicalSchemaMigrationTests(unittest.TestCase):
    def test_receipt_sale_mode_migration_preserves_existing_lines_and_journals(self):
        journals_sql = "SELECT * FROM receipt_item_journal ORDER BY transaction_journal_id"
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'receipt_modes.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0018_partial_refund_decision")
            engine = create_engine(url)
            try:
                with engine.begin() as conn:
                    _insert_legacy_receipt_with_identical_lines(conn)
                    conn.execute(text(
                        "INSERT INTO product (id, name, sale_mode, pack_count, unit_size, default_unit, "
                        "package_size, created_at) VALUES "
                        "(2, 'Bananas', 'loose_weight', 1, 1, 'kg', 1, CURRENT_TIMESTAMP)"
                    ))
                    conn.execute(text("UPDATE receiptitem SET product_id = 2, quantity = 1.5 WHERE id = 2"))
                    conn.execute(text(
                        "INSERT INTO receipt_item_journal (transaction_journal_id, receipt_item_id, "
                        "firefly_transaction_id, expected_line_journals, created_at) "
                        "VALUES (101, 2, 10, 1, CURRENT_TIMESTAMP)"
                    ))
                    before = (conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(), conn.execute(text(journals_sql)).all())
                command.upgrade(cfg, "head")
                self.assertIn("sale_mode", {c["name"] for c in inspect(engine).get_columns("receiptitem")})
                with engine.begin() as conn:
                    self.assertEqual(conn.execute(text("SELECT sale_mode FROM receiptitem ORDER BY id")).scalars().all(),
                                     ["packaged", "loose_weight"])
                    conn.execute(text("UPDATE product SET sale_mode = 'packaged' WHERE id = 2"))
                    self.assertEqual(conn.execute(text("SELECT sale_mode FROM receiptitem WHERE id = 2")).scalar_one(),
                                     "loose_weight")
                    self.assertEqual((conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(),
                                      conn.execute(text(journals_sql)).all()), before)
                command.downgrade(cfg, "0018_partial_refund_decision")
                self.assertNotIn("sale_mode", {c["name"] for c in inspect(engine).get_columns("receiptitem")})
                with engine.connect() as conn:
                    self.assertEqual((conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(),
                                      conn.execute(text(journals_sql)).all()), before)
            finally:
                engine.dispose()

    def test_retired_push_migration_leaves_existing_receipts_alone(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'retired.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0016_receipt_line_identity")
            engine = create_engine(url)
            try:
                with engine.begin() as conn:
                    _insert_legacy_receipt_with_identical_lines(conn)
                    conn.execute(text("INSERT INTO receipt_item_journal "
                                      "(transaction_journal_id, receipt_item_id, firefly_transaction_id, created_at) "
                                      "VALUES (101, 1, 10, CURRENT_TIMESTAMP)"))
                    before = conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all()
                command.upgrade(cfg, "head")
                with engine.begin() as conn:
                    self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM retired_receipt_push")).scalar_one(), 0)
                    self.assertIsNone(conn.execute(text("SELECT expected_line_journals FROM receipt_item_journal")).scalar_one())
                    conn.execute(text("INSERT INTO retired_receipt_push (firefly_transaction_id, receipt_id) VALUES (9, 1)"))
                command.downgrade(cfg, "0016_receipt_line_identity")
                self.assertNotIn("retired_receipt_push", inspect(engine).get_table_names())
                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(), before)
                    self.assertEqual(conn.execute(text("SELECT transaction_journal_id FROM receipt_item_journal")).scalar_one(), 101)
            finally:
                engine.dispose()

    def test_upgrade_0008_to_0009_backfills_product_packaging_and_creates_sync_tables(self):
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test_mig.db"
            db_url = f"sqlite:///{db_path}"

            cfg = Config(str(backend_dir / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_dir / "migrations"))
            cfg.set_main_option("sqlalchemy.url", db_url)

            command.upgrade(cfg, "0008_asset_account_metadata")

            engine = create_engine(db_url)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO product (name, default_unit, package_size, created_at) "
                            "VALUES ('Spaghetti N.5', 'g', 500.0, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO tag (name, \"group\", created_at) "
                            "VALUES ('Bio', 'Attribute', CURRENT_TIMESTAMP)"
                        )
                    )

                command.upgrade(cfg, "head")

                inspector = inspect(engine)
                tables = set(inspector.get_table_names())
                self.assertIn("tag_implication", tables)
                self.assertIn("item_firefly_alias", tables)
                self.assertIn("firefly_synced_split", tables)
                self.assertIn("firefly_sync_state", tables)

                with engine.connect() as conn:
                    row = conn.execute(
                        text(
                            "SELECT sale_mode, pack_count, unit_size, package_size, firefly_category_name "
                            "FROM product WHERE name = 'Spaghetti N.5'"
                        )
                    ).fetchone()
                    self.assertIsNotNone(row)
                    self.assertEqual(row[0], "packaged")
                    self.assertEqual(row[1], 1)
                    self.assertEqual(row[2], 500.0)
                    self.assertEqual(row[3], 500.0)
                    self.assertIsNone(row[4])
            finally:
                engine.dispose()

    def test_upgrade_0009_to_0010_creates_firefly_sync_job_table(self):
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test_mig_0010.db"
            db_url = f"sqlite:///{db_path}"

            cfg = Config(str(backend_dir / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_dir / "migrations"))
            cfg.set_main_option("sqlalchemy.url", db_url)

            command.upgrade(cfg, "0009_canonical_items_and_firefly_sync")
            command.upgrade(cfg, "0010_firefly_sync_jobs")

            engine = create_engine(db_url)
            try:
                inspector = inspect(engine)
                tables = set(inspector.get_table_names())
                self.assertIn("firefly_sync_job", tables)
                cols = {c["name"] for c in inspector.get_columns("firefly_sync_job")}
                self.assertTrue(
                    {
                        "id",
                        "job_type",
                        "product_id",
                        "product_name",
                        "status",
                        "total_transactions",
                        "processed_transactions",
                        "updated_transactions",
                        "total_splits",
                        "linked_splits",
                        "updated_splits",
                        "failed_count",
                        "failed_transactions_json",
                        "target_journal_ids_json",
                        "error_message",
                        "dismissed_at",
                        "created_at",
                        "started_at",
                        "finished_at",
                    }.issubset(cols)
                )
            finally:
                engine.dispose()

    def test_upgrade_0011_to_0012_adds_verification_status_nullable_qty_and_scoped_aliases(self):
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test_mig_0012.db"
            db_url = f"sqlite:///{db_path}"

            cfg = Config(str(backend_dir / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_dir / "migrations"))
            cfg.set_main_option("sqlalchemy.url", db_url)

            command.upgrade(cfg, "0011_sanitize_redundant_product_tags")

            engine = create_engine(db_url)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO product (id, name, sale_mode, pack_count, unit_size, default_unit, package_size, created_at) "
                            "VALUES (1, 'Spaghetti N.5', 'packaged', 1, 500.0, 'g', 500.0, CURRENT_TIMESTAMP), "
                            "(2, 'Banane Bio', 'loose_weight', 1, 1.0, 'kg', 1.0, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO item_firefly_alias (product_id, raw_description, normalized_description, created_at) "
                            "VALUES (2, 'Banane Bio', 'banane bio', CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO pricerecord (product_id, firefly_account_id, recorded_date, regular_price, paid_price, is_discount, quantity, unit, package_size, source_type, created_at) "
                            "VALUES "
                            "(1, 10, '2026-11-20', 1.20, 1.20, 0, 1.0, 'g', 500.0, 'firefly_sync', CURRENT_TIMESTAMP), "
                            "(2, 10, '2026-11-21', 2.40, 2.40, 0, 1.0, 'kg', 1.0, 'firefly_sync', CURRENT_TIMESTAMP), "
                            "(2, 10, '2026-11-22', 2.80, 2.80, 0, 1.2, 'kg', 1.0, 'receipt', CURRENT_TIMESTAMP)"
                        )
                    )

                command.upgrade(cfg, "head")

                inspector = inspect(engine)
                price_cols = {c["name"]: c for c in inspector.get_columns("pricerecord")}
                self.assertIn("verification_status", price_cols)
                self.assertTrue(price_cols["quantity"]["nullable"])

                alias_cols = {c["name"]: c for c in inspector.get_columns("item_firefly_alias")}
                self.assertTrue({"company_id", "firefly_account_id", "scope_key"}.issubset(alias_cols.keys()))

                with engine.connect() as conn:
                    rows = conn.execute(
                        text("SELECT product_id, source_type, verification_status FROM pricerecord ORDER BY id")
                    ).fetchall()
                    self.assertEqual(
                        [(r[0], r[1], r[2]) for r in rows],
                        [
                            (1, "firefly_sync", "verified"),
                            (2, "firefly_sync", "needs_review"),
                            (2, "receipt", "verified"),
                        ],
                    )
                    alias_row = conn.execute(
                        text("SELECT normalized_description, scope_key, company_id, firefly_account_id FROM item_firefly_alias")
                    ).fetchone()
                    self.assertEqual(tuple(alias_row), ("banane bio", "global", None, None))
            finally:
                engine.dispose()

    def test_upgrade_0013_to_0014_adds_split_merge_groups_and_tx_time(self):
        backend_dir = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test_mig_0014.db"
            db_url = f"sqlite:///{db_path}"

            cfg = Config(str(backend_dir / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_dir / "migrations"))
            cfg.set_main_option("sqlalchemy.url", db_url)

            command.upgrade(cfg, "0013_add_receipt_group_title")
            command.upgrade(cfg, "0014_split_merge_groups")

            engine = create_engine(db_url)
            try:
                inspector = inspect(engine)
                tables = set(inspector.get_table_names())
                self.assertIn("split_merge_group", tables)

                group_cols = {c["name"] for c in inspector.get_columns("split_merge_group")}
                self.assertTrue({"id", "product_id", "created_at"}.issubset(group_cols))

                split_cols = {c["name"] for c in inspector.get_columns("firefly_synced_split")}
                self.assertTrue({"tx_time", "merge_group_id"}.issubset(split_cols))

                price_cols = {c["name"] for c in inspector.get_columns("pricerecord")}
                self.assertTrue({"merged_into_group_id", "merge_group_id"}.issubset(price_cols))

                command.downgrade(cfg, "0013_add_receipt_group_title")
                inspector_down = inspect(engine)
                self.assertNotIn("split_merge_group", set(inspector_down.get_table_names()))
                self.assertNotIn(
                    "tx_time",
                    {c["name"] for c in inspector_down.get_columns("firefly_synced_split")},
                )
                self.assertNotIn(
                    "merge_group_id",
                    {c["name"] for c in inspector_down.get_columns("pricerecord")},
                )

                command.upgrade(cfg, "head")
                inspector_up = inspect(engine)
                self.assertIn("split_merge_group", set(inspector_up.get_table_names()))
            finally:
                engine.dispose()

    def test_upgrade_0014_to_0015_adds_refund_state_without_reclassifying_existing_rows(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_url = f"sqlite:///{Path(tmpdir) / 'test_mig_0015.db'}"
            cfg = _alembic_config(db_url)
            command.upgrade(cfg, "0014_split_merge_groups")

            engine = create_engine(db_url)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO product (id, name, sale_mode, pack_count, unit_size, default_unit, package_size, created_at) "
                            "VALUES (1, 'Yogurt', 'packaged', 1, 1.0, 'pcs', 1.0, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO split_merge_group (id, product_id, created_at) "
                            "VALUES (1, 1, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO firefly_synced_split (transaction_journal_id, firefly_transaction_id, tx_type, tx_date, "
                            "amount_cents, description, normalized_description, firefly_expense_account_id, linked_product_id, "
                            "merge_group_id, is_ignored) VALUES "
                            "(101, 10, 'withdrawal', '2026-10-01', 200, 'Yogurt', 'yogurt', 77, 1, 1, 0), "
                            "(102, 10, 'withdrawal', '2026-10-01', 300, 'Yogurt', 'yogurt', 77, 1, 1, 0), "
                            "(103, 11, 'withdrawal', '2026-10-02', 500, 'Pane', 'pane', 88, NULL, NULL, 1)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO pricerecord (id, product_id, firefly_account_id, recorded_date, regular_price, paid_price, "
                            "is_discount, quantity, unit, source_type, transaction_journal_id, merged_into_group_id, merge_group_id, "
                            "verification_status, created_at) VALUES "
                            "(1, 1, 77, '2026-10-01', 2.0, 2.0, 0, 1.0, 'pcs', 'firefly_sync', 101, 1, NULL, 'verified', CURRENT_TIMESTAMP), "
                            "(2, 1, 77, '2026-10-01', 3.0, 3.0, 0, 1.0, 'pcs', 'firefly_sync', 102, 1, NULL, 'verified', CURRENT_TIMESTAMP), "
                            "(3, 1, 77, '2026-10-01', 5.0, 5.0, 0, 1.0, 'pcs', 'merged_firefly_sync', NULL, NULL, 1, 'verified', CURRENT_TIMESTAMP), "
                            "(4, 1, 99, '2026-09-15', 4.0, 4.0, 0, 1.0, 'pcs', 'manual', NULL, NULL, NULL, 'verified', CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text("INSERT INTO firefly_sync_state (id, high_watermark_date) VALUES (1, '2026-10-02')")
                    )
                with engine.connect() as conn:
                    splits_before = conn.execute(text(SPLIT_SNAPSHOT_SQL)).fetchall()
                    prices_before = conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall()

                command.upgrade(cfg, "0015_store_refund_accounts")

                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text(SPLIT_SNAPSHOT_SQL)).fetchall(), splits_before)
                    self.assertEqual(conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall(), prices_before)
                    self.assertEqual(
                        conn.execute(
                            text("SELECT COUNT(*) FROM firefly_synced_split WHERE firefly_source_account_id IS NOT NULL")
                        ).scalar_one(),
                        0,
                    )
                    self.assertEqual(
                        conn.execute(text("SELECT COUNT(*) FROM refund_account_mapping")).scalar_one(),
                        0,
                    )
                    state = conn.execute(
                        text("SELECT high_watermark_date, modification_scan_started_at FROM firefly_sync_state")
                    ).one()
                    self.assertEqual(tuple(state), ("2026-10-02", None))

                command.downgrade(cfg, "0014_split_merge_groups")
                inspector_down = inspect(engine)
                self.assertNotIn("refund_account_mapping", set(inspector_down.get_table_names()))
                self.assertNotIn(
                    "firefly_source_account_id",
                    {c["name"] for c in inspector_down.get_columns("firefly_synced_split")},
                )
                self.assertNotIn(
                    "modification_scan_started_at",
                    {c["name"] for c in inspector_down.get_columns("firefly_sync_state")},
                )
                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text(SPLIT_SNAPSHOT_SQL)).fetchall(), splits_before)
                    self.assertEqual(conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall(), prices_before)

                command.upgrade(cfg, "head")
                self.assertIn("refund_account_mapping", set(inspect(engine).get_table_names()))
            finally:
                engine.dispose()

    def test_fresh_and_upgraded_databases_share_refund_state_schema(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            fresh_engine = create_engine(f"sqlite:///{Path(tmpdir) / 'fresh.db'}")
            upgraded_url = f"sqlite:///{Path(tmpdir) / 'upgraded.db'}"
            cfg = _alembic_config(upgraded_url)
            command.upgrade(cfg, "0014_split_merge_groups")
            command.upgrade(cfg, "head")
            upgraded_engine = create_engine(upgraded_url)
            try:
                create_db_and_tables(fresh_engine)

                def refund_schema(engine):
                    inspector = inspect(engine)
                    split_cols = {c["name"]: c for c in inspector.get_columns("firefly_synced_split")}
                    state_cols = {c["name"]: c for c in inspector.get_columns("firefly_sync_state")}
                    return {
                        "mapping_columns": {
                            c["name"]: c["nullable"]
                            for c in inspector.get_columns("refund_account_mapping")
                        },
                        "mapping_pk": inspector.get_pk_constraint("refund_account_mapping")[
                            "constrained_columns"
                        ],
                        "mapping_indexes": {
                            (idx["name"], tuple(idx["column_names"]), bool(idx["unique"]))
                            for idx in inspector.get_indexes("refund_account_mapping")
                        },
                        "source_nullable": split_cols["firefly_source_account_id"]["nullable"],
                        "source_indexed": any(
                            idx["column_names"] == ["firefly_source_account_id"]
                            for idx in inspector.get_indexes("firefly_synced_split")
                        ),
                        "cursor_nullable": state_cols["modification_scan_started_at"]["nullable"],
                    }

                fresh = refund_schema(fresh_engine)
                self.assertEqual(fresh, refund_schema(upgraded_engine))
                self.assertEqual(fresh["mapping_pk"], ["liability_account_id"])
                self.assertFalse(fresh["mapping_columns"]["store_account_id"])
                self.assertIn(
                    ("ix_refund_account_mapping_store_account_id", ("store_account_id",), True),
                    fresh["mapping_indexes"],
                )
                self.assertTrue(fresh["source_nullable"])
                self.assertTrue(fresh["source_indexed"])
                self.assertTrue(fresh["cursor_nullable"])

                for engine in (fresh_engine, upgraded_engine):
                    with self.subTest(engine=str(engine.url)):
                        with engine.begin() as conn:
                            _insert_refund_mapping(conn, liability_id=501, store_id=77)
                            _insert_refund_mapping(conn, liability_id=502, store_id=88)
                        with self.assertRaises(IntegrityError, msg="one refund account per store"):
                            with engine.begin() as conn:
                                _insert_refund_mapping(conn, liability_id=503, store_id=77)
                        with self.assertRaises(IntegrityError, msg="one store per refund account"):
                            with engine.begin() as conn:
                                _insert_refund_mapping(conn, liability_id=501, store_id=99)
                        with engine.connect() as conn:
                            rows = conn.execute(
                                text(
                                    "SELECT liability_account_id, store_account_id, history_status, history_error "
                                    "FROM refund_account_mapping ORDER BY liability_account_id"
                                )
                            ).fetchall()
                        self.assertEqual(
                            [tuple(r) for r in rows],
                            [(501, 77, "pending", None), (502, 88, "pending", None)],
                        )
            finally:
                fresh_engine.dispose()
                upgraded_engine.dispose()

    def test_upgrade_0015_to_0016_adds_line_identity_without_linking_legacy_prices(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_url = f"sqlite:///{Path(tmpdir) / 'test_mig_0016.db'}"
            cfg = _alembic_config(db_url)
            command.upgrade(cfg, "0015_store_refund_accounts")

            engine = create_engine(db_url)
            try:
                with engine.begin() as conn:
                    _insert_legacy_receipt_with_identical_lines(conn)
                    conn.execute(
                        text(
                            "INSERT INTO pricerecord (id, product_id, firefly_account_id, recorded_date, regular_price, paid_price, "
                            "is_discount, quantity, unit, source_type, verification_status, created_at) VALUES "
                            "(1, 1, 77, '2026-10-01', 5.0, 5.0, 0, 1.0, 'pcs', 'receipt', 'verified', CURRENT_TIMESTAMP), "
                            "(2, 1, 77, '2026-10-01', 5.0, 5.0, 0, 1.0, 'pcs', 'receipt', 'verified', CURRENT_TIMESTAMP), "
                            "(3, 1, 99, '2026-09-15', 4.0, 4.0, 0, 1.0, 'pcs', 'manual', 'verified', CURRENT_TIMESTAMP)"
                        )
                    )
                with engine.connect() as conn:
                    receipts_before = conn.execute(text(RECEIPT_SNAPSHOT_SQL)).fetchall()
                    prices_before = conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall()

                command.upgrade(cfg, "0016_receipt_line_identity")

                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text(RECEIPT_SNAPSHOT_SQL)).fetchall(), receipts_before)
                    self.assertEqual(conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall(), prices_before)
                    self.assertEqual(
                        conn.execute(
                            text("SELECT COUNT(*) FROM pricerecord WHERE receipt_item_id IS NOT NULL")
                        ).scalar_one(),
                        0,
                    )
                    self.assertEqual(
                        conn.execute(text("SELECT COUNT(*) FROM receipt_item_journal")).scalar_one(),
                        0,
                    )

                command.downgrade(cfg, "0015_store_refund_accounts")
                inspector_down = inspect(engine)
                self.assertNotIn("receipt_item_journal", set(inspector_down.get_table_names()))
                self.assertNotIn(
                    "receipt_item_id",
                    {c["name"] for c in inspector_down.get_columns("pricerecord")},
                )
                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text(RECEIPT_SNAPSHOT_SQL)).fetchall(), receipts_before)
                    self.assertEqual(conn.execute(text(PRICE_SNAPSHOT_SQL)).fetchall(), prices_before)

                command.upgrade(cfg, "head")
                self.assertIn("receipt_item_journal", set(inspect(engine).get_table_names()))
            finally:
                engine.dispose()

    def test_fresh_and_upgraded_databases_share_receipt_line_identity_schema(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            fresh_engine = create_engine(f"sqlite:///{Path(tmpdir) / 'fresh.db'}")
            upgraded_url = f"sqlite:///{Path(tmpdir) / 'upgraded.db'}"
            cfg = _alembic_config(upgraded_url)
            command.upgrade(cfg, "0015_store_refund_accounts")
            command.upgrade(cfg, "head")
            upgraded_engine = create_engine(upgraded_url)
            try:
                create_db_and_tables(fresh_engine)

                def line_identity_schema(engine):
                    inspector = inspect(engine)
                    price_cols = {c["name"]: c for c in inspector.get_columns("pricerecord")}
                    return {
                        "journal_columns": {
                            c["name"]: c["nullable"] for c in inspector.get_columns("receipt_item_journal")
                        },
                        "journal_pk": inspector.get_pk_constraint("receipt_item_journal")["constrained_columns"],
                        "journal_indexes": {
                            (tuple(idx["column_names"]), bool(idx["unique"]))
                            for idx in inspector.get_indexes("receipt_item_journal")
                        },
                        "journal_fks": {
                            (tuple(fk["constrained_columns"]), fk["referred_table"], (fk.get("options") or {}).get("ondelete"))
                            for fk in inspector.get_foreign_keys("receipt_item_journal")
                        },
                        "price_line_nullable": price_cols["receipt_item_id"]["nullable"],
                        "price_line_indexes": {
                            bool(idx["unique"])
                            for idx in inspector.get_indexes("pricerecord")
                            if idx["column_names"] == ["receipt_item_id"]
                        },
                        "price_line_fks": {
                            (fk["referred_table"], tuple(fk["referred_columns"]))
                            for fk in inspector.get_foreign_keys("pricerecord")
                            if fk["constrained_columns"] == ["receipt_item_id"]
                        },
                    }

                fresh = line_identity_schema(fresh_engine)
                self.assertEqual(fresh, line_identity_schema(upgraded_engine))
                self.assertEqual(fresh["journal_pk"], ["transaction_journal_id"])
                self.assertFalse(fresh["journal_columns"]["receipt_item_id"])
                self.assertFalse(fresh["journal_columns"]["firefly_transaction_id"])
                self.assertIn((("receipt_item_id",), False), fresh["journal_indexes"])
                self.assertIn((("receipt_item_id",), "receiptitem", "CASCADE"), fresh["journal_fks"])
                self.assertTrue(fresh["price_line_nullable"])
                self.assertEqual(fresh["price_line_indexes"], {True})
                self.assertEqual(fresh["price_line_fks"], {("receiptitem", ("id",))})

                for engine in (fresh_engine, upgraded_engine):
                    with self.subTest(engine=str(engine.url)):
                        with engine.begin() as conn:
                            _insert_legacy_receipt_with_identical_lines(conn)
                            conn.execute(
                                text(
                                    "INSERT INTO receipt_item_journal "
                                    "(transaction_journal_id, receipt_item_id, firefly_transaction_id, created_at) VALUES "
                                    "(9001, 1, 90, CURRENT_TIMESTAMP), (9002, 1, 91, CURRENT_TIMESTAMP), "
                                    "(9003, 2, 91, CURRENT_TIMESTAMP)"
                                )
                            )
                            conn.execute(
                                text(
                                    "INSERT INTO pricerecord (product_id, firefly_account_id, recorded_date, regular_price, "
                                    "paid_price, is_discount, unit, source_type, verification_status, receipt_item_id, created_at) VALUES "
                                    "(1, 77, '2026-10-01', 5.0, 5.0, 0, 'pcs', 'receipt', 'verified', 1, CURRENT_TIMESTAMP), "
                                    "(1, 77, '2026-10-01', 5.0, 5.0, 0, 'pcs', 'receipt', 'verified', 2, CURRENT_TIMESTAMP), "
                                    "(1, 99, '2026-09-15', 4.0, 4.0, 0, 'pcs', 'manual', 'verified', NULL, CURRENT_TIMESTAMP), "
                                    "(1, 99, '2026-09-16', 4.0, 4.0, 0, 'pcs', 'manual', 'verified', NULL, CURRENT_TIMESTAMP)"
                                )
                            )
                        with self.assertRaises(IntegrityError, msg="one line per journal"):
                            with engine.begin() as conn:
                                conn.execute(
                                    text(
                                        "INSERT INTO receipt_item_journal "
                                        "(transaction_journal_id, receipt_item_id, firefly_transaction_id, created_at) "
                                        "VALUES (9001, 2, 90, CURRENT_TIMESTAMP)"
                                    )
                                )
                        with self.assertRaises(IntegrityError, msg="one price observation per line"):
                            with engine.begin() as conn:
                                conn.execute(
                                    text(
                                        "INSERT INTO pricerecord (product_id, firefly_account_id, recorded_date, regular_price, "
                                        "paid_price, is_discount, unit, source_type, verification_status, receipt_item_id, created_at) "
                                        "VALUES (1, 77, '2026-10-01', 5.0, 5.0, 0, 'pcs', 'receipt', 'verified', 1, CURRENT_TIMESTAMP)"
                                    )
                                )
                        with engine.connect() as conn:
                            journals = conn.execute(
                                text(
                                    "SELECT receipt_item_id, COUNT(*) FROM receipt_item_journal "
                                    "GROUP BY receipt_item_id ORDER BY receipt_item_id"
                                )
                            ).fetchall()
                        self.assertEqual([tuple(r) for r in journals], [(1, 2), (2, 1)])
            finally:
                fresh_engine.dispose()
                upgraded_engine.dispose()

    def test_partial_refund_decision_migration_adds_only_its_table(self):
        journals_sql = "SELECT * FROM receipt_item_journal ORDER BY transaction_journal_id"
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'decisions.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0017_retired_receipt_push")
            engine = create_engine(url)
            try:
                with engine.begin() as conn:
                    _insert_legacy_receipt_with_identical_lines(conn)
                    conn.execute(text("INSERT INTO receipt_item_journal (transaction_journal_id, receipt_item_id, "
                                      "firefly_transaction_id, expected_line_journals, created_at) "
                                      "VALUES (101, 1, 10, 1, CURRENT_TIMESTAMP)"))
                    before = (conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(), conn.execute(text(journals_sql)).all())
                command.upgrade(cfg, "head")
                with engine.connect() as conn:
                    self.assertEqual(conn.execute(text("SELECT COUNT(*) FROM partial_refund_decision")).scalar_one(), 0)
                    self.assertEqual((conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(),
                                      conn.execute(text(journals_sql)).all()), before)
                command.downgrade(cfg, "0017_retired_receipt_push")
                self.assertNotIn("partial_refund_decision", inspect(engine).get_table_names())
                with engine.connect() as conn:
                    self.assertEqual((conn.execute(text(RECEIPT_SNAPSHOT_SQL)).all(),
                                      conn.execute(text(journals_sql)).all()), before)
            finally:
                engine.dispose()

    def test_fresh_and_upgraded_databases_share_partial_refund_decision_schema(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            fresh_engine = create_engine(f"sqlite:///{Path(tmpdir) / 'fresh.db'}")
            upgraded_url = f"sqlite:///{Path(tmpdir) / 'upgraded.db'}"
            cfg = _alembic_config(upgraded_url)
            command.upgrade(cfg, "0017_retired_receipt_push")
            command.upgrade(cfg, "head")
            upgraded_engine = create_engine(upgraded_url)
            try:
                create_db_and_tables(fresh_engine)

                def decision_schema(engine):
                    inspector = inspect(engine)
                    return {
                        "columns": {c["name"]: c["nullable"] for c in inspector.get_columns("partial_refund_decision")},
                        "pk": inspector.get_pk_constraint("partial_refund_decision")["constrained_columns"],
                        "indexes": {(tuple(idx["column_names"]), bool(idx["unique"]))
                                    for idx in inspector.get_indexes("partial_refund_decision")},
                        "fks": {(tuple(fk["constrained_columns"]), fk["referred_table"],
                                 (fk.get("options") or {}).get("ondelete"))
                                for fk in inspector.get_foreign_keys("partial_refund_decision")},
                    }

                fresh = decision_schema(fresh_engine)
                self.assertEqual(fresh, decision_schema(upgraded_engine))
                self.assertEqual(fresh["pk"], ["transaction_journal_id"])
                self.assertEqual(fresh["fks"], {(("receipt_item_id",), "receiptitem", "CASCADE")})

                for engine in (fresh_engine, upgraded_engine):
                    with self.subTest(engine=str(engine.url)):
                        with engine.begin() as conn:
                            conn.execute(text("PRAGMA foreign_keys=ON"))
                            _insert_legacy_receipt_with_identical_lines(conn)
                            conn.execute(text(
                                "INSERT INTO partial_refund_decision (transaction_journal_id, firefly_transaction_id, "
                                "kind, receipt_item_id, purchase_journal_id, basis, created_at) VALUES "
                                "(552, 10, 'refund', 1, NULL, 'net', CURRENT_TIMESTAMP), "
                                "(652, 65, 'refund', NULL, 651, 'checkout', CURRENT_TIMESTAMP)"
                            ))
                            conn.execute(text("DELETE FROM receiptitem WHERE id = 1"))
                            remaining = conn.execute(text(
                                "SELECT transaction_journal_id FROM partial_refund_decision")).scalars().all()
                        self.assertEqual(remaining, [652])
            finally:
                fresh_engine.dispose()
                upgraded_engine.dispose()

    def test_music_store_orders_migration_upgrade_downgrade_and_auto_migrate(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'music_orders.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0019_receipt_item_sale_mode")
            engine = create_engine(url)
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO account_metadata "
                            "(firefly_account_id, role, category, business_types, created_at, updated_at) "
                            "VALUES (10, 'ecommerce', 'General', '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )

                command.upgrade(cfg, "0020_music_store_orders")
                inspector = inspect(engine)
                self.assertIn("music_order", inspector.get_table_names())
                self.assertIn("music_order_track", inspector.get_table_names())
                meta_cols = {c["name"] for c in inspector.get_columns("account_metadata")}
                self.assertIn("music_store_provider", meta_cols)

                with engine.connect() as conn:
                    row = conn.execute(
                        text(
                            "SELECT role, category, music_store_provider "
                            "FROM account_metadata WHERE firefly_account_id = 10"
                        )
                    ).one()
                    self.assertEqual(tuple(row), ("ecommerce", "General", None))

                command.downgrade(cfg, "0019_receipt_item_sale_mode")
                inspector_down = inspect(engine)
                self.assertNotIn("music_order", inspector_down.get_table_names())
                self.assertNotIn("music_order_track", inspector_down.get_table_names())
                meta_cols_down = {c["name"] for c in inspector_down.get_columns("account_metadata")}
                self.assertNotIn("music_store_provider", meta_cols_down)

                # Verify auto_migrate_sqlite_columns parity on a 0019 DB
                create_db_and_tables(engine)
                inspector_auto = inspect(engine)
                self.assertIn("music_order", inspector_auto.get_table_names())
                self.assertIn("music_order_track", inspector_auto.get_table_names())
                meta_cols_auto = {c["name"] for c in inspector_auto.get_columns("account_metadata")}
                self.assertIn("music_store_provider", meta_cols_auto)
                meta_idx_auto = {idx["name"] for idx in inspector_auto.get_indexes("account_metadata")}
                self.assertIn("uq_account_metadata_music_store_provider", meta_idx_auto)
            finally:
                engine.dispose()

    def test_0021_unique_music_store_provider_enforces_one_to_one_and_allows_nulls(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'music_provider_unique.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0021_unique_music_store_provider")
            engine = create_engine(url)
            try:
                inspector = inspect(engine)
                meta_idx = {idx["name"] for idx in inspector.get_indexes("account_metadata")}
                self.assertIn("uq_account_metadata_music_store_provider", meta_idx)

                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO account_metadata "
                            "(firefly_account_id, role, business_types, music_store_provider, created_at, updated_at) "
                            "VALUES "
                            "(1, 'music_store', '[]', 'beatport', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(2, 'unclassified', '[]', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(3, 'unclassified', '[]', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )

                with self.assertRaises(Exception):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO account_metadata "
                                "(firefly_account_id, role, business_types, music_store_provider, created_at, updated_at) "
                                "VALUES (4, 'music_store', '[]', 'beatport', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                command.downgrade(cfg, "0020_music_store_orders")
                inspector_down = inspect(engine)
                meta_idx_down = {idx["name"] for idx in inspector_down.get_indexes("account_metadata")}
                self.assertNotIn("uq_account_metadata_music_store_provider", meta_idx_down)
            finally:
                engine.dispose()

    def test_0022_people_and_account_links_migration_and_constraints(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'people_links.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0021_unique_music_store_provider")
            engine = create_engine(url)
            configure_sqlite_pragmas(engine, foreign_keys=True)
            try:
                command.upgrade(cfg, "0022_people_and_account_links")
                inspector = inspect(engine)
                tables = set(inspector.get_table_names())
                self.assertIn("person", tables)
                self.assertIn("person_account_link", tables)

                person_idx = {idx["name"] for idx in inspector.get_indexes("person")}
                self.assertIn("ix_person_normalized_name", person_idx)

                link_idx = {idx["name"] for idx in inspector.get_indexes("person_account_link")}
                self.assertIn("ix_person_account_link_person_id", link_idx)
                self.assertIn("ix_person_account_link_account_type", link_idx)
                self.assertIn("uq_person_account_link_type_currency", link_idx)

                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO person (id, display_name, normalized_name, created_at, updated_at) "
                            "VALUES "
                            "(1, 'Enrico Casella', 'enrico casella', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(2, 'Martina Puccio', 'martina puccio', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )

                # 1. normalized_name must be unique
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO person (id, display_name, normalized_name, created_at, updated_at) "
                                "VALUES (3, 'Enrico  Casella', 'enrico casella', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                # 2. Multi-currency links for same person & type (EUR + USD) succeed
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO person_account_link "
                            "(firefly_account_id, person_id, account_type, currency_code, created_at, updated_at) "
                            "VALUES "
                            "(6291662, 1, 'liability', 'EUR', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), "
                            "(6291663, 1, 'liability', 'USD', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )

                # 3. Duplicate (person_id, account_type, currency_code) rejected
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO person_account_link "
                                "(firefly_account_id, person_id, account_type, currency_code, created_at, updated_at) "
                                "VALUES (999001, 1, 'liability', 'EUR', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                # 4. Same firefly_account_id cannot belong to two people (PK uniqueness)
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO person_account_link "
                                "(firefly_account_id, person_id, account_type, currency_code, created_at, updated_at) "
                                "VALUES (6291662, 2, 'liability', 'EUR', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                # 5. Deleting person cascades to person_account_link
                with engine.begin() as conn:
                    conn.execute(text("DELETE FROM person WHERE id = 1"))
                with engine.connect() as conn:
                    remaining = conn.execute(
                        text("SELECT COUNT(*) FROM person_account_link WHERE person_id = 1")
                    ).scalar_one()
                    self.assertEqual(remaining, 0)

                # Downgrade removes both tables cleanly
                command.downgrade(cfg, "0021_unique_music_store_provider")
                inspector_down = inspect(engine)
                tables_down = set(inspector_down.get_table_names())
                self.assertNotIn("person", tables_down)
                self.assertNotIn("person_account_link", tables_down)

                # Verify SQLModel.metadata.create_all parity on a 0021 DB
                create_db_and_tables(engine)
                inspector_auto = inspect(engine)
                self.assertIn("person", inspector_auto.get_table_names())
                self.assertIn("person_account_link", inspector_auto.get_table_names())
                auto_person_idx = {idx["name"] for idx in inspector_auto.get_indexes("person")}
                self.assertIn("ix_person_normalized_name", auto_person_idx)
                auto_link_idx = {
                    idx["name"] for idx in inspector_auto.get_indexes("person_account_link")
                }
                self.assertIn("uq_person_account_link_type_currency", auto_link_idx)
            finally:
                engine.dispose()

    def test_0023_shared_subscriptions_migration_and_constraints(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            url = f"sqlite:///{Path(tmpdir) / 'shared_subs.db'}"
            cfg = _alembic_config(url)
            command.upgrade(cfg, "0022_people_and_account_links")
            engine = create_engine(url)
            configure_sqlite_pragmas(engine, foreign_keys=True)
            try:
                command.upgrade(cfg, "0023_shared_subscriptions")
                inspector = inspect(engine)
                tables = set(inspector.get_table_names())
                self.assertIn("shared_subscription", tables)
                self.assertIn("shared_subscription_member", tables)

                sub_idx = {idx["name"] for idx in inspector.get_indexes("shared_subscription")}
                self.assertIn("ix_shared_subscription_slug", sub_idx)

                member_idx = {
                    idx["name"] for idx in inspector.get_indexes("shared_subscription_member")
                }
                self.assertIn("ix_shared_subscription_member_subscription_id", member_idx)
                self.assertIn("ix_shared_subscription_member_person_id", member_idx)
                self.assertIn("uq_shared_subscription_member_sub_person", member_idx)

                with engine.begin() as conn:
                    conn.execute(
                        text(
                            "INSERT INTO person (id, display_name, normalized_name, created_at, updated_at) "
                            "VALUES (1, 'Martina Puccio', 'martina puccio', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO shared_subscription "
                            "(id, slug, display_name, title_template, created_at, updated_at) "
                            "VALUES (10, 'icloud', 'iCloud+', 'Abbonamento iCloud+ {month} {year}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )
                    conn.execute(
                        text(
                            "INSERT INTO shared_subscription_member "
                            "(id, subscription_id, person_id, weight, sort_order, created_at, updated_at) "
                            "VALUES (100, 10, 1, 1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                        )
                    )

                # Unique slug enforced
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO shared_subscription "
                                "(id, slug, display_name, title_template, created_at, updated_at) "
                                "VALUES (11, 'icloud', 'iCloud+ Dup', 'Abbonamento iCloud+ {month} {year}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                # Unique (subscription_id, person_id) enforced
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(
                            text(
                                "INSERT INTO shared_subscription_member "
                                "(id, subscription_id, person_id, weight, sort_order, created_at, updated_at) "
                                "VALUES (101, 10, 1, 2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
                            )
                        )

                # ON DELETE RESTRICT blocks deleting referenced Person
                with self.assertRaises(IntegrityError):
                    with engine.begin() as conn:
                        conn.execute(text("DELETE FROM person WHERE id = 1"))

                # ON DELETE CASCADE removes member rows when deleting SharedSubscription
                with engine.begin() as conn:
                    conn.execute(text("DELETE FROM shared_subscription WHERE id = 10"))
                with engine.connect() as conn:
                    remaining = conn.execute(
                        text("SELECT COUNT(*) FROM shared_subscription_member")
                    ).scalar_one()
                    self.assertEqual(remaining, 0)

                # Downgrade to 0022 removes both tables cleanly
                command.downgrade(cfg, "0022_people_and_account_links")
                inspector_down = inspect(engine)
                tables_down = set(inspector_down.get_table_names())
                self.assertNotIn("shared_subscription", tables_down)
                self.assertNotIn("shared_subscription_member", tables_down)

                # Verify create_db_and_tables parity on a 0022 DB
                create_db_and_tables(engine)
                inspector_auto = inspect(engine)
                self.assertIn("shared_subscription", inspector_auto.get_table_names())
                self.assertIn("shared_subscription_member", inspector_auto.get_table_names())
                auto_sub_idx = {
                    idx["name"] for idx in inspector_auto.get_indexes("shared_subscription")
                }
                self.assertIn("ix_shared_subscription_slug", auto_sub_idx)
                auto_mem_idx = {
                    idx["name"]
                    for idx in inspector_auto.get_indexes("shared_subscription_member")
                }
                self.assertIn("uq_shared_subscription_member_sub_person", auto_mem_idx)
            finally:
                engine.dispose()


if __name__ == "__main__":
    unittest.main()

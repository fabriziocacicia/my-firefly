import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup
from app.models.product import Product
from app.models.receipt import (
    PartialRefundDecision,
    Receipt,
    ReceiptItem,
    ReceiptItemJournal,
)


class PriceSummaryEndpointTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        configure_sqlite_pragmas(self.engine, foreign_keys=True)
        SQLModel.metadata.create_all(self.engine)

        def override_get_session():
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_session] = override_get_session
        self.client = TestClient(app)

    def tearDown(self):
        app.dependency_overrides.clear()
        SQLModel.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _fetch_summaries(self) -> dict[int, dict]:
        # Guard against any outbound Firefly HTTP calls in /prices/summary.
        with (
            patch(
                "app.api.v1.prices.firefly_client.resolve_expense_account_names",
                side_effect=AssertionError("Unexpected Firefly resolve_expense_account_names call"),
            ),
            patch(
                "app.api.v1.prices.firefly_client._get_client",
                side_effect=AssertionError("Unexpected Firefly HTTP call"),
            ),
        ):
            res = self.client.get("/api/v1/prices/summary")
        self.assertEqual(res.status_code, 200, res.text)
        return {row["product_id"]: row for row in res.json()}

    def _assert_matches_history(self, product_id: int, summary: dict, expected_label: str):
        with patch(
            "app.api.v1.prices.firefly_client.resolve_expense_account_names",
            new=AsyncMock(return_value={20: "Conad", 21: "Esselunga"}),
        ):
            hist_res = self.client.get(f"/api/v1/prices/history/{product_id}")
        self.assertEqual(hist_res.status_code, 200, hist_res.text)
        hist = hist_res.json()
        records = hist["records"]

        self.assertEqual(summary["product_id"], product_id)
        self.assertEqual(summary["normalized_unit_label"], expected_label)
        self.assertEqual(summary["record_count"], len(records))
        self.assertEqual(summary["analysis"], hist["analysis"])

        if not records:
            self.assertIsNone(summary["latest_recorded_date"])
            self.assertIsNone(summary["latest_paid_price"])
            self.assertIsNone(summary["latest_normalized_unit_price"])
            self.assertIsNone(summary["analysis"])
        else:
            latest = records[-1]
            self.assertEqual(summary["latest_recorded_date"], latest["recorded_date"])
            self.assertEqual(summary["latest_paid_price"], latest["paid_price"])
            self.assertEqual(
                summary["latest_normalized_unit_price"],
                latest["normalized_unit_price"],
            )

    def test_products_without_prices_and_unit_labels(self):
        with Session(self.engine) as session:
            p_kg = Product(name="Flour", default_unit="g", sale_mode="packaged", unit_size=500, package_size=500)
            p_l = Product(name="Sparkling Water", default_unit="ml", sale_mode="packaged", pack_count=6, unit_size=330, package_size=1980)
            p_pc = Product(name="Sponges", default_unit="pcs", sale_mode="packaged", pack_count=2, unit_size=1, package_size=2)
            session.add_all([p_kg, p_l, p_pc])
            session.commit()
            ids = (p_kg.id, p_l.id, p_pc.id)

        summaries = self._fetch_summaries()
        self.assertEqual(set(summaries.keys()), set(ids))
        self._assert_matches_history(ids[0], summaries[ids[0]], "€/kg")
        self._assert_matches_history(ids[1], summaries[ids[1]], "€/L")
        self._assert_matches_history(ids[2], summaries[ids[2]], "€/pc")

    def test_latest_visible_price_uses_its_own_unit_not_the_catalog_default(self):
        with Session(self.engine) as session:
            product = Product(name="Melon", default_unit="pcs")
            session.add(product)
            session.flush()
            pid = product.id
            for day, unit, quantity in [(2, "kg", 2), (1, "pcs", 1)]:
                session.add(PriceRecord(
                    product_id=pid, firefly_account_id=20, recorded_date=date(2026, 4, day),
                    paid_price=6, regular_price=6, quantity=quantity, unit=unit,
                    normalized_unit_price=6 / quantity, source_type="manual",
                ))
            session.commit()

        summary = self._fetch_summaries()[pid]
        self.assertEqual(summary["latest_normalized_unit_price"], 3)
        self._assert_matches_history(pid, summary, "€/kg")

    def test_deal_ratings_and_multipack_normalization_parity(self):
        with Session(self.engine) as session:
            p_atl = Product(name="Cola", default_unit="ml", sale_mode="packaged", pack_count=6, unit_size=330, package_size=1980)
            p_great = Product(name="Pasta", default_unit="g", sale_mode="packaged", unit_size=500, package_size=500)
            p_good = Product(name="Milk", default_unit="l", sale_mode="packaged", unit_size=1, package_size=1)
            p_reg = Product(name="Oil", default_unit="l", sale_mode="packaged", unit_size=1, package_size=1)
            session.add_all([p_atl, p_great, p_good, p_reg])
            session.flush()

            # ALL_TIME_LOW (latest 3.50 < reg 5.00 and lowest)
            session.add_all([
                PriceRecord(product_id=p_atl.id, firefly_account_id=20, recorded_date=date(2026, 1, 1), paid_price=5.00, regular_price=5.00, quantity=1, unit="ml", package_size=1980, normalized_unit_price=2.525, normalized_regular_price=2.525, source_type="manual"),
                PriceRecord(product_id=p_atl.id, firefly_account_id=20, recorded_date=date(2026, 2, 1), paid_price=3.50, regular_price=5.00, is_discount=True, quantity=1, unit="ml", package_size=1980, normalized_unit_price=1.768, normalized_regular_price=2.525, source_type="manual"),
            ])
            # GREAT_DEAL (>=20% below baseline 2.00, not lowest because 1.40 exists)
            session.add_all([
                PriceRecord(product_id=p_great.id, firefly_account_id=20, recorded_date=date(2026, 1, 1), paid_price=1.40, regular_price=2.00, is_discount=True, quantity=1, unit="g", package_size=500, normalized_unit_price=2.8, normalized_regular_price=4.0, source_type="manual"),
                PriceRecord(product_id=p_great.id, firefly_account_id=20, recorded_date=date(2026, 1, 15), paid_price=2.00, regular_price=2.00, quantity=1, unit="g", package_size=500, normalized_unit_price=4.0, normalized_regular_price=4.0, source_type="manual"),
                PriceRecord(product_id=p_great.id, firefly_account_id=20, recorded_date=date(2026, 2, 1), paid_price=1.50, regular_price=2.00, is_discount=True, quantity=1, unit="g", package_size=500, normalized_unit_price=3.0, normalized_regular_price=4.0, source_type="manual"),
            ])
            # GOOD_DEAL (>=10% and <20% below baseline 2.00, not lowest)
            session.add_all([
                PriceRecord(product_id=p_good.id, firefly_account_id=20, recorded_date=date(2026, 1, 1), paid_price=1.50, regular_price=2.00, is_discount=True, quantity=1, unit="l", package_size=1, normalized_unit_price=1.5, normalized_regular_price=2.0, source_type="manual"),
                PriceRecord(product_id=p_good.id, firefly_account_id=20, recorded_date=date(2026, 1, 15), paid_price=2.00, regular_price=2.00, quantity=1, unit="l", package_size=1, normalized_unit_price=2.0, normalized_regular_price=2.0, source_type="manual"),
                PriceRecord(product_id=p_good.id, firefly_account_id=20, recorded_date=date(2026, 2, 1), paid_price=1.70, regular_price=2.00, is_discount=True, quantity=1, unit="l", package_size=1, normalized_unit_price=1.7, normalized_regular_price=2.0, source_type="manual"),
            ])
            # REGULAR
            session.add(
                PriceRecord(product_id=p_reg.id, firefly_account_id=20, recorded_date=date(2026, 2, 1), paid_price=8.00, regular_price=8.00, quantity=1, unit="l", package_size=1, normalized_unit_price=8.0, normalized_regular_price=8.0, source_type="manual")
            )
            session.commit()
            ids = (p_atl.id, p_great.id, p_good.id, p_reg.id)

        summaries = self._fetch_summaries()
        self.assertEqual(summaries[ids[0]]["analysis"]["deal_rating"], "ALL_TIME_LOW")
        self.assertEqual(summaries[ids[1]]["analysis"]["deal_rating"], "GREAT_DEAL")
        self.assertEqual(summaries[ids[2]]["analysis"]["deal_rating"], "GOOD_DEAL")
        self.assertEqual(summaries[ids[3]]["analysis"]["deal_rating"], "REGULAR")

        self._assert_matches_history(ids[0], summaries[ids[0]], "€/L")
        self._assert_matches_history(ids[1], summaries[ids[1]], "€/kg")
        self._assert_matches_history(ids[2], summaries[ids[2]], "€/L")
        self._assert_matches_history(ids[3], summaries[ids[3]], "€/L")

    def test_loose_weight_missing_and_quantified_records(self):
        with Session(self.engine) as session:
            apples = Product(name="Red Apples", sale_mode="loose_weight", default_unit="kg", pack_count=1, unit_size=1, package_size=1)
            session.add(apples)
            session.flush()
            session.add_all([
                PriceRecord(product_id=apples.id, firefly_account_id=20, recorded_date=date(2026, 1, 10), paid_price=3.00, regular_price=3.00, quantity=1.5, unit="kg", package_size=1, normalized_unit_price=2.0, normalized_regular_price=2.0, source_type="manual"),
                PriceRecord(product_id=apples.id, firefly_account_id=20, recorded_date=date(2026, 2, 10), paid_price=2.40, regular_price=2.40, quantity=None, unit="kg", package_size=1, normalized_unit_price=None, normalized_regular_price=None, source_type="firefly_sync", verification_status="missing"),
            ])
            session.commit()
            pid = apples.id

        summaries = self._fetch_summaries()
        self.assertIsNone(summaries[pid]["latest_normalized_unit_price"])
        self._assert_matches_history(pid, summaries[pid], "€/kg")

    def test_merged_voucher_splits_before_after_and_unmerge_parity(self):
        with Session(self.engine) as session:
            pasta = Product(name="Fusilli", sale_mode="packaged", default_unit="g", unit_size=500, package_size=500)
            session.add(pasta)
            session.flush()
            pid = pasta.id
            s1 = FireflySyncedSplit(
                transaction_journal_id=5011, firefly_transaction_id=501, tx_date=date(2026, 3, 1),
                tx_time="18:34:00", amount_cents=90, description="Fusilli", normalized_description="fusilli",
                firefly_expense_account_id=20, linked_product_id=pid,
            )
            s2 = FireflySyncedSplit(
                transaction_journal_id=5021, firefly_transaction_id=502, tx_date=date(2026, 3, 1),
                tx_time="18:34:00", amount_cents=60, description="Fusilli", normalized_description="fusilli",
                firefly_expense_account_id=20, linked_product_id=pid,
            )
            r1 = PriceRecord(
                product_id=pid, firefly_account_id=20, recorded_date=date(2026, 3, 1),
                paid_price=0.90, regular_price=0.90, quantity=1, unit="g", package_size=500,
                normalized_unit_price=1.80, normalized_regular_price=1.80,
                firefly_transaction_id=501, transaction_journal_id=5011, source_type="firefly_sync",
            )
            r2 = PriceRecord(
                product_id=pid, firefly_account_id=20, recorded_date=date(2026, 3, 1),
                paid_price=0.60, regular_price=0.60, quantity=1, unit="g", package_size=500,
                normalized_unit_price=1.20, normalized_regular_price=1.20,
                firefly_transaction_id=502, transaction_journal_id=5021, source_type="firefly_sync",
            )
            session.add_all([s1, s2, r1, r2])
            session.commit()
            r_ids = [r1.id, r2.id]

        # Before merge
        before = self._fetch_summaries()[pid]
        self.assertEqual(before["record_count"], 2)
        self._assert_matches_history(pid, before, "€/kg")

        # After merge
        merge_res = self.client.post("/api/v1/prices/merge", json={"product_id": pid, "price_record_ids": r_ids})
        self.assertEqual(merge_res.status_code, 201, merge_res.text)
        group_id = merge_res.json()["merge_group_id"]

        after = self._fetch_summaries()[pid]
        self.assertEqual(after["record_count"], 1)
        self.assertEqual(after["latest_paid_price"], 1.50)
        self._assert_matches_history(pid, after, "€/kg")

        # After unmerge
        unmerge_res = self.client.delete(f"/api/v1/prices/merge/{group_id}")
        self.assertEqual(unmerge_res.status_code, 204)

        restored = self._fetch_summaries()[pid]
        self.assertEqual(restored["record_count"], 2)
        self._assert_matches_history(pid, restored, "€/kg")

    def test_redirected_full_returns_and_incomplete_partial_merges_excluded(self):
        with Session(self.engine) as session:
            full_ret = Product(name="Returned Jacket", sale_mode="packaged", default_unit="pcs", package_size=1)
            part_merge = Product(name="Voucher Coffee", sale_mode="packaged", default_unit="g", unit_size=250, package_size=250)
            session.add_all([full_ret, part_merge])
            session.flush()
            p_ret_id, p_merge_id = full_ret.id, part_merge.id

            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            # Redirected full return
            session.add(FireflySyncedSplit(
                transaction_journal_id=7011, firefly_transaction_id=701, tx_date=date(2026, 3, 2),
                amount_cents=5000, description="Returned Jacket", normalized_description="returned jacket",
                firefly_source_account_id=1, firefly_expense_account_id=90, linked_product_id=p_ret_id,
            ))
            session.add_all([
                PriceRecord(product_id=p_ret_id, firefly_account_id=20, recorded_date=date(2026, 2, 1), paid_price=40.0, regular_price=40.0, quantity=1, unit="pcs", package_size=1, normalized_unit_price=40.0, normalized_regular_price=40.0, source_type="manual"),
                PriceRecord(product_id=p_ret_id, firefly_account_id=20, recorded_date=date(2026, 3, 2), paid_price=50.0, regular_price=50.0, quantity=1, unit="pcs", package_size=1, normalized_unit_price=50.0, normalized_regular_price=50.0, firefly_transaction_id=701, transaction_journal_id=7011, source_type="firefly_sync"),
            ])

            # Incomplete partial merge return
            grp = SplitMergeGroup(product_id=p_merge_id)
            session.add(grp)
            session.flush()
            session.add(FireflySyncedSplit(
                transaction_journal_id=8011, firefly_transaction_id=801, tx_date=date(2026, 3, 3),
                amount_cents=200, description="Voucher Coffee", normalized_description="voucher coffee",
                firefly_source_account_id=1, firefly_expense_account_id=90, linked_product_id=p_merge_id,
                merge_group_id=grp.id,
            ))
            session.add_all([
                PriceRecord(product_id=p_merge_id, firefly_account_id=20, recorded_date=date(2026, 3, 3), paid_price=2.0, regular_price=2.0, transaction_journal_id=8011, source_type="firefly_sync", merged_into_group_id=grp.id),
                PriceRecord(product_id=p_merge_id, firefly_account_id=20, recorded_date=date(2026, 3, 3), paid_price=3.0, regular_price=3.0, transaction_journal_id=8021, source_type="firefly_sync", merged_into_group_id=grp.id),
                PriceRecord(product_id=p_merge_id, firefly_account_id=20, recorded_date=date(2026, 3, 3), paid_price=5.0, regular_price=5.0, source_type="merged_firefly_sync", merge_group_id=grp.id),
            ])
            session.commit()

        summaries = self._fetch_summaries()
        self._assert_matches_history(p_ret_id, summaries[p_ret_id], "€/pc")
        self.assertEqual(summaries[p_ret_id]["record_count"], 1)
        self.assertEqual(summaries[p_ret_id]["latest_paid_price"], 40.0)

        self._assert_matches_history(p_merge_id, summaries[p_merge_id], "€/kg")
        self.assertEqual(summaries[p_merge_id]["record_count"], 0)
        self.assertIsNone(summaries[p_merge_id]["analysis"])

    def test_confirmed_net_vs_checkout_and_pending_partial_refund_parity(self):
        with Session(self.engine) as session:
            p_net = Product(name="Coffee Beans", sale_mode="packaged", default_unit="kg", unit_size=1, package_size=1)
            p_chk = Product(name="Olive Oil", sale_mode="packaged", default_unit="l", unit_size=1, package_size=1)
            p_pend = Product(name="Cheese", sale_mode="packaged", default_unit="kg", unit_size=1, package_size=1)
            session.add_all([p_net, p_chk, p_pend])
            session.flush()
            ids = (p_net.id, p_chk.id, p_pend.id)

            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))

            # Confirmed NET partial refund on receipt line (10.00 paid, 2.00 refunded -> 8.00)
            rec_net = Receipt(firefly_account_id=20, purchase_date=date(2026, 4, 1), total_amount=10.0, firefly_transaction_id=910)
            rec_chk = Receipt(firefly_account_id=20, purchase_date=date(2026, 4, 2), total_amount=10.0, firefly_transaction_id=920)
            rec_pend = Receipt(firefly_account_id=20, purchase_date=date(2026, 4, 3), total_amount=10.0, firefly_transaction_id=930)
            session.add_all([rec_net, rec_chk, rec_pend])
            session.flush()

            item_net = ReceiptItem(receipt_id=rec_net.id, product_id=p_net.id, quantity=1, unit="kg", package_size=1, paid_price=10.0, regular_price=10.0, line_total=10.0)
            item_chk = ReceiptItem(receipt_id=rec_chk.id, product_id=p_chk.id, quantity=1, unit="l", package_size=1, paid_price=10.0, regular_price=10.0, line_total=10.0)
            item_pend = ReceiptItem(receipt_id=rec_pend.id, product_id=p_pend.id, quantity=1, unit="kg", package_size=1, paid_price=10.0, regular_price=10.0, line_total=10.0)
            session.add_all([item_net, item_chk, item_pend])
            session.flush()

            session.add_all([
                ReceiptItemJournal(transaction_journal_id=9101, receipt_item_id=item_net.id, firefly_transaction_id=910, expected_line_journals=1),
                ReceiptItemJournal(transaction_journal_id=9201, receipt_item_id=item_chk.id, firefly_transaction_id=920, expected_line_journals=1),
                ReceiptItemJournal(transaction_journal_id=9301, receipt_item_id=item_pend.id, firefly_transaction_id=930, expected_line_journals=1),
                FireflySyncedSplit(transaction_journal_id=9101, firefly_transaction_id=910, tx_date=date(2026, 4, 1), amount_cents=800, description="Coffee Beans", normalized_description="coffee beans", firefly_source_account_id=1, firefly_expense_account_id=20, linked_product_id=p_net.id),
                FireflySyncedSplit(transaction_journal_id=9102, firefly_transaction_id=910, tx_date=date(2026, 4, 1), amount_cents=200, description="Refund Coffee", normalized_description="refund coffee", firefly_source_account_id=1, firefly_expense_account_id=90, tx_type="withdrawal"),
                FireflySyncedSplit(transaction_journal_id=9201, firefly_transaction_id=920, tx_date=date(2026, 4, 2), amount_cents=700, description="Olive Oil", normalized_description="olive oil", firefly_source_account_id=1, firefly_expense_account_id=20, linked_product_id=p_chk.id),
                FireflySyncedSplit(transaction_journal_id=9202, firefly_transaction_id=920, tx_date=date(2026, 4, 2), amount_cents=300, description="Refund Oil", normalized_description="refund oil", firefly_source_account_id=1, firefly_expense_account_id=90, tx_type="withdrawal"),
                FireflySyncedSplit(transaction_journal_id=9301, firefly_transaction_id=930, tx_date=date(2026, 4, 3), amount_cents=600, description="Cheese", normalized_description="cheese", firefly_source_account_id=1, firefly_expense_account_id=20, linked_product_id=p_pend.id),
                FireflySyncedSplit(transaction_journal_id=9302, firefly_transaction_id=930, tx_date=date(2026, 4, 3), amount_cents=400, description="Refund Cheese", normalized_description="refund cheese", firefly_source_account_id=1, firefly_expense_account_id=90, tx_type="withdrawal"),
                PriceRecord(product_id=p_net.id, firefly_account_id=20, recorded_date=date(2026, 4, 1), paid_price=10.0, regular_price=10.0, quantity=1, unit="kg", package_size=1, normalized_unit_price=10.0, normalized_regular_price=10.0, source_type="receipt", receipt_item_id=item_net.id),
                PriceRecord(product_id=p_chk.id, firefly_account_id=20, recorded_date=date(2026, 4, 2), paid_price=10.0, regular_price=10.0, quantity=1, unit="l", package_size=1, normalized_unit_price=10.0, normalized_regular_price=10.0, source_type="receipt", receipt_item_id=item_chk.id),
                PriceRecord(product_id=p_pend.id, firefly_account_id=20, recorded_date=date(2026, 4, 3), paid_price=10.0, regular_price=10.0, quantity=1, unit="kg", package_size=1, normalized_unit_price=10.0, normalized_regular_price=10.0, source_type="receipt", receipt_item_id=item_pend.id),
                PartialRefundDecision(transaction_journal_id=9102, firefly_transaction_id=910, kind="refund", receipt_item_id=item_net.id, basis="net"),
                PartialRefundDecision(transaction_journal_id=9202, firefly_transaction_id=920, kind="refund", receipt_item_id=item_chk.id, basis="checkout"),
            ])
            session.commit()

        summaries = self._fetch_summaries()
        self._assert_matches_history(ids[0], summaries[ids[0]], "€/kg")
        self.assertEqual(summaries[ids[0]]["latest_paid_price"], 8.0)

        self._assert_matches_history(ids[1], summaries[ids[1]], "€/L")
        self.assertEqual(summaries[ids[1]]["latest_paid_price"], 10.0)

        self._assert_matches_history(ids[2], summaries[ids[2]], "€/kg")
        self.assertEqual(summaries[ids[2]]["record_count"], 0)
        self.assertIsNone(summaries[ids[2]]["analysis"])


if __name__ == "__main__":
    unittest.main()

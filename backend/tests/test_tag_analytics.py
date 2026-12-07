import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel, Session, select

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup
from app.models.product import Product
from app.models.receipt import Receipt, ReceiptItem
from app.models.tag import ProductTagLink, Tag, TagImplication


class TagAnalyticsTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite://",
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

        with Session(self.engine) as session:
            t_food = Tag(name="Alimentari", firefly_tag_id=1)
            t_fruit = Tag(name="Frutta", firefly_tag_id=2)
            t_apples = Tag(name="Mele", firefly_tag_id=3)
            t_bio = Tag(name="Bio", firefly_tag_id=4)
            session.add_all([t_food, t_fruit, t_apples, t_bio])
            session.commit()
            for t in (t_food, t_fruit, t_apples, t_bio):
                session.refresh(t)
            session.add_all(
                [
                    TagImplication(child_tag_id=t_apples.id, parent_tag_id=t_fruit.id),
                    TagImplication(child_tag_id=t_fruit.id, parent_tag_id=t_food.id),
                ]
            )
            session.commit()

            p_mele_bio = Product(
                name="Mele Rosse Bio 600g",
                sale_mode="packaged",
                pack_count=1,
                unit_size=600.0,
                default_unit="g",
                package_size=600.0,
                firefly_category_name="Groceries",
            )
            p_mele_std = Product(
                name="Mele Golden 1kg",
                sale_mode="packaged",
                pack_count=1,
                unit_size=1.0,
                default_unit="kg",
                package_size=1.0,
                firefly_category_name="Groceries",
            )
            p_pasta_bio = Product(
                name="Pasta Bio 500g",
                sale_mode="packaged",
                pack_count=1,
                unit_size=500.0,
                default_unit="g",
                package_size=500.0,
                firefly_category_name="Groceries",
            )
            session.add_all([p_mele_bio, p_mele_std, p_pasta_bio])
            session.commit()
            for p in (p_mele_bio, p_mele_std, p_pasta_bio):
                session.refresh(p)

            session.add_all(
                [
                    ProductTagLink(product_id=p_mele_bio.id, tag_id=t_apples.id),
                    ProductTagLink(product_id=p_mele_bio.id, tag_id=t_bio.id),
                    ProductTagLink(product_id=p_mele_std.id, tag_id=t_apples.id),
                    ProductTagLink(product_id=p_pasta_bio.id, tag_id=t_bio.id),
                ]
            )
            session.commit()

            # 1. Companion receipt pushed to Firefly (tx 900): 2x Mele Bio = €4.80
            rec_pushed = Receipt(
                firefly_account_id=20,
                purchase_date=date(2026, 11, 20),
                total_amount=4.80,
                firefly_transaction_id=900,
            )
            session.add(rec_pushed)
            session.commit()
            session.refresh(rec_pushed)
            session.add(
                ReceiptItem(
                    receipt_id=rec_pushed.id,
                    product_id=p_mele_bio.id,
                    quantity=2,
                    unit="g",
                    package_size=600.0,
                    paid_price=2.40,
                    regular_price=2.40,
                    line_total=4.80,
                )
            )
            # Also present in FireflySyncedSplit for tx 900 -> MUST NOT double count
            session.add(
                FireflySyncedSplit(
                    transaction_journal_id=9001,
                    firefly_transaction_id=900,
                    tx_date=date(2026, 11, 20),
                    amount_cents=240,
                    description="Mele Rosse Bio 600g",
                    normalized_description="mele rosse bio 600g",
                    firefly_expense_account_id=20,
                    firefly_category_name="Groceries",
                    linked_product_id=p_mele_bio.id,
                )
            )

            # 2. Historical linked Firefly splits (not from companion receipt)
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=551,
                        firefly_transaction_id=55,
                        tx_date=date(2026, 11, 10),
                        amount_cents=240,
                        description="Mele Rosse Bio 600g",
                        normalized_description="mele rosse bio 600g",
                        firefly_expense_account_id=20,
                        firefly_category_name="Groceries",
                        linked_product_id=p_mele_bio.id,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=561,
                        firefly_transaction_id=56,
                        tx_date=date(2026, 11, 12),
                        amount_cents=180,
                        description="Mele Golden 1kg",
                        normalized_description="mele golden 1kg",
                        firefly_expense_account_id=20,
                        firefly_category_name="Groceries",
                        linked_product_id=p_mele_std.id,
                    ),
                ]
            )

            # 3. Local-only receipt for Pasta Bio: €1.50
            rec_local = Receipt(
                firefly_account_id=20,
                purchase_date=date(2026, 11, 22),
                total_amount=1.50,
            )
            session.add(rec_local)
            session.commit()
            session.refresh(rec_local)
            session.add(
                ReceiptItem(
                    receipt_id=rec_local.id,
                    product_id=p_pasta_bio.id,
                    quantity=1,
                    unit="g",
                    package_size=500.0,
                    paid_price=1.50,
                    regular_price=1.50,
                    line_total=1.50,
                )
            )

            # PriceRecords for Mele Bio (€4.00/kg and €5.00/kg)
            session.add_all(
                [
                    PriceRecord(
                        product_id=p_mele_bio.id,
                        firefly_account_id=20,
                        recorded_date=date(2026, 11, 10),
                        regular_price=2.40,
                        paid_price=2.40,
                        unit="g",
                        package_size=600.0,
                        normalized_unit_price=4.0,
                        transaction_journal_id=551,
                        source_type="firefly_sync",
                    ),
                    PriceRecord(
                        product_id=p_mele_bio.id,
                        firefly_account_id=20,
                        recorded_date=date(2026, 11, 20),
                        regular_price=3.00,
                        paid_price=3.00,
                        unit="g",
                        package_size=600.0,
                        normalized_unit_price=5.0,
                        source_type="receipt",
                    ),
                ]
            )
            session.commit()

            self.tag_ids = {
                "Alimentari": t_food.id,
                "Frutta": t_fruit.id,
                "Mele": t_apples.id,
                "Bio": t_bio.id,
            }

    def tearDown(self):
        app.dependency_overrides.clear()
        self.engine.dispose()

    def test_hierarchical_single_and_multi_tag_intersections_without_double_counting(self):
        # Query Frutta -> matches Mele Rosse Bio (€4.80 + €2.40 = €7.20) + Mele Golden (€1.80) = €9.00
        fruit_resp = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Frutta']}"
        )
        self.assertEqual(fruit_resp.status_code, 200)
        fruit = fruit_resp.json()
        self.assertEqual(fruit["total_spend"], 9.0)
        self.assertEqual(fruit["matching_item_count"], 2)

        # Query Frutta + Bio -> matches ONLY Mele Rosse Bio (€7.20)
        fruit_bio_resp = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Frutta']}&tag_ids={self.tag_ids['Bio']}"
        )
        self.assertEqual(fruit_bio_resp.status_code, 200)
        fruit_bio = fruit_bio_resp.json()
        self.assertEqual(fruit_bio["total_spend"], 7.2)
        self.assertEqual(fruit_bio["matching_item_count"], 1)
        item = fruit_bio["items"][0]
        self.assertEqual(item["product_name"], "Mele Rosse Bio 600g")
        self.assertEqual(item["min_unit_price"], 4.0)
        self.assertEqual(item["latest_unit_price"], 5.0)
        self.assertEqual(item["normalized_unit_label"], "€/kg")

        # Query Bio -> matches Mele Rosse Bio (€7.20) + Pasta Bio (€1.50) = €8.70
        bio_resp = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}"
        )
        self.assertEqual(bio_resp.status_code, 200)
        self.assertEqual(bio_resp.json()["total_spend"], 8.7)

        # Date window excludes synced split on 2026-11-10, keeps 2026-11-20 receipt (€4.80) + Pasta Bio (€1.50)
        window_resp = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}&start_date=2026-11-15&category_name=Groceries"
        )
        self.assertEqual(window_resp.status_code, 200)
        self.assertEqual(window_resp.json()["total_spend"], 6.3)

        # Ignored split is excluded even if linked_product_id is set
        with Session(self.engine) as session:
            s551 = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)
            ).first()
            s551.is_ignored = True
            session.add(s551)
            session.commit()
        after_ignore = self.client.get(f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}")
        self.assertEqual(after_ignore.json()["total_spend"], 6.3)

        # Empty tag_ids returns all catalog items
        all_resp = self.client.get("/api/v1/analytics/tags")
        self.assertEqual(all_resp.status_code, 200)
        self.assertEqual(all_resp.json()["matching_item_count"], 3)

    def test_merged_voucher_splits_count_as_single_purchase_with_exact_spend_and_unit_price(self):
        with Session(self.engine) as session:
            pasta = session.exec(
                select(Product).where(Product.name == "Pasta Bio 500g")
            ).first()
            pasta_id = pasta.id
            s1 = FireflySyncedSplit(
                transaction_journal_id=8801,
                firefly_transaction_id=880,
                tx_date=date(2026, 11, 25),
                tx_time="19:15:00",
                amount_cents=90,
                description="Pasta Bio",
                normalized_description="pasta bio",
                firefly_expense_account_id=20,
                linked_product_id=pasta_id,
            )
            s2 = FireflySyncedSplit(
                transaction_journal_id=8802,
                firefly_transaction_id=881,
                tx_date=date(2026, 11, 25),
                tx_time="19:15:00",
                amount_cents=60,
                description="Pasta Bio",
                normalized_description="pasta bio",
                firefly_expense_account_id=20,
                linked_product_id=pasta_id,
            )
            p1 = PriceRecord(
                product_id=pasta_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 25),
                regular_price=0.90,
                paid_price=0.90,
                quantity=1.0,
                unit="g",
                package_size=500.0,
                normalized_unit_price=1.80,
                normalized_regular_price=1.80,
                firefly_transaction_id=880,
                transaction_journal_id=8801,
                source_type="firefly_sync",
            )
            p2 = PriceRecord(
                product_id=pasta_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 25),
                regular_price=0.60,
                paid_price=0.60,
                quantity=1.0,
                unit="g",
                package_size=500.0,
                normalized_unit_price=1.20,
                normalized_regular_price=1.20,
                firefly_transaction_id=881,
                transaction_journal_id=8802,
                source_type="firefly_sync",
            )
            session.add_all([s1, s2, p1, p2])
            session.commit()
            session.refresh(p1)
            session.refresh(p2)
            p1_id, p2_id = p1.id, p2.id

        # Query Alimentari + Bio? Better: query only Bio and inspect Pasta Bio item
        before = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}&start_date=2026-11-24"
        ).json()
        self.assertEqual(before["total_spend"], 1.50)
        self.assertEqual(before["total_purchases"], 2)
        self.assertEqual(before["items"][0]["min_unit_price"], 1.2)

        with patch(
            "app.api.v1.prices.firefly_client.resolve_expense_account_names",
            new=AsyncMock(return_value={20: "Conad"}),
        ):
            merge_resp = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": pasta_id, "price_record_ids": [p1_id, p2_id]},
            )
            self.assertEqual(merge_resp.status_code, 201)
            group_id = merge_resp.json()["merge_group_id"]

        after = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}&start_date=2026-11-24"
        ).json()
        self.assertEqual(after["total_spend"], 1.50)
        self.assertEqual(after["total_purchases"], 1)
        self.assertEqual(after["items"][0]["purchase_count"], 1)
        self.assertEqual(after["items"][0]["min_unit_price"], 3.0)

        # Unmerge restores purchase count back to 2
        self.assertEqual(self.client.delete(f"/api/v1/prices/merge/{group_id}").status_code, 204)
        restored = self.client.get(
            f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}&start_date=2026-11-24"
        ).json()
        self.assertEqual(restored["total_spend"], 1.50)
        self.assertEqual(restored["total_purchases"], 2)

    def test_missing_merged_journal_is_not_evidence_of_a_complete_return(self):
        with Session(self.engine) as session:
            original = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 561)).one()
            pid = original.linked_product_id
            group = SplitMergeGroup(product_id=pid)
            session.add(group)
            session.flush()
            gid = group.id
            original.merge_group_id = gid
            original.firefly_expense_account_id = 90
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for jid, price in [(561, 1.8), (571, 2.2)]:
                session.add(PriceRecord(product_id=pid, firefly_account_id=20, recorded_date=original.tx_date,
                                        paid_price=price, regular_price=price, transaction_journal_id=jid,
                                        source_type="firefly_sync", merged_into_group_id=gid))
            session.add(PriceRecord(product_id=pid, firefly_account_id=20, recorded_date=original.tx_date,
                                    paid_price=4, regular_price=4, source_type="merged_firefly_sync", merge_group_id=gid))
            session.commit()

        history = self.client.get(f"/api/v1/prices/history/{pid}").json()
        self.assertEqual(history["refund_merge_groups"], [{"merge_group_id": gid, "status": "needs_review"}])
        self.assertEqual(history["records"], [])
        case, = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual((case["kind"], case["merge_group_id"], case["journal_ids"], case["candidates"]),
                         ("partial_merge", gid, [561, 571], []))
        fruit = self.client.get(f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Frutta']}").json()
        self.assertEqual((fruit["total_spend"], fruit["total_purchases"]), (7.2, 2))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", return_value={20: "Store"})
    def test_unique_legacy_line_does_not_claim_another_receipts_identical_price(self, _names):
        day = date(2027, 2, 2)
        with Session(self.engine) as session:
            pid = session.exec(select(Product.id).where(Product.name == "Mele Golden 1kg")).one()
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for group in (800, None):
                receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=group)
                session.add(receipt)
                session.flush()
                item = ReceiptItem(receipt_id=receipt.id, product_id=pid, paid_price=5, regular_price=5, line_total=5)
                price = PriceRecord(product_id=pid, firefly_account_id=20, paid_price=5, regular_price=5,
                                    quantity=1, package_size=1, recorded_date=day, source_type="receipt")
                session.add_all([item, price])
                session.flush()
                if group is None:
                    other_line, other_price = item.id, price.id
            for jid, source, dest in [(8001, 1, 90), (8002, 90, 1)]:
                session.add(FireflySyncedSplit(transaction_journal_id=jid, firefly_transaction_id=800, tx_date=day,
                            amount_cents=500, description="Mele Golden 1kg", normalized_description="mele golden 1kg",
                            firefly_expense_account_id=dest, firefly_source_account_id=source))
            session.commit()

        stats = self.client.get(f"/api/v1/analytics/tags?start_date={day}&end_date={day}").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (5, 1))
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        case, = self.client.get(queue).json()["items"]
        self.assertEqual((case["kind"], case["candidates"]), ("unmatched_price", []))
        def prices():
            return [r["id"] for r in self.client.get(f"/api/v1/prices/history/{pid}").json()["records"]
                    if r["recorded_date"] == str(day)]
        self.assertEqual(len(prices()), 2)
        with Session(self.engine) as session:
            session.get(PriceRecord, other_price).receipt_item_id = other_line
            session.commit()
        self.assertEqual(prices(), [other_price])
        self.assertEqual(self.client.get(queue).json()["total"], 0)

    @patch("app.api.v1.receipts.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    @patch("app.api.v1.receipts.firefly_client.get_expense_account", new_callable=AsyncMock)
    @patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", new_callable=AsyncMock)
    def test_receipt_return_filters_one_line_and_its_price_until_unmapped_or_repushed(self, assets, store, names):
        names.return_value = {20: "Store"}
        assets.return_value = [{"id": "1"}, {"id": "2"}]
        store.return_value = {"id": "20", "attributes": {"name": "Store", "active": True}}
        with Session(self.engine) as session:
            product = Product(name="Test item", default_unit="pcs", package_size=1)
            session.add(product)
            session.commit()
            pid = product.id

        receipt = self.client.post("/api/v1/receipts/", json={
            "firefly_account_id": 20, "purchase_date": "2027-01-19", "source_account_id": 1,
            "payment_mode": "split_vouchers", "voucher_account_id": 2, "voucher_count": 1, "voucher_unit_value": 35,
            "items": [{"product_id": pid, "paid_price": price} for price in (30, 10)],
        }).json()
        receipt_url = f"/api/v1/receipts/{receipt['id']}"
        group_ids = iter((710, 711, 712, 713))

        def create_group(payload):
            gid = next(group_ids)
            return {"data": {"id": str(gid), "attributes": {"transactions": [
                {"transaction_journal_id": str(gid * 10 + i), "external_id": split["external_id"]}
                for i, split in enumerate(payload["transactions"], start=1)
            ]}}}

        def stats(month):
            result = self.client.get("/api/v1/analytics/tags", params={
                "start_date": f"2027-{month}-01", "end_date": f"2027-{month}-28",
            }).json()
            return result["total_spend"], result["total_purchases"]

        def history():
            return sorted((p["source_type"], p["paid_price"]) for p in
                          self.client.get(f"/api/v1/prices/history/{pid}").json()["records"])

        def reviews():
            return self.client.get("/api/v1/firefly-sync/backlog").json()["refund_review_count"]

        with patch("app.api.v1.receipts.firefly_client.create_transaction", side_effect=create_group):
            pushed = self.client.post(receipt_url + "/push-to-firefly")
        self.assertEqual(pushed.status_code, 200, pushed.text)
        with Session(self.engine) as session:
            # The EUR 10 line straddles the boundary: the first EUR 5 is on the voucher.
            for jid, source, dest, cents, month in (
                (7101, 2, 20, 3000, 1), (7102, 2, 20, 500, 1),
                (7111, 1, 90, 500, 1), (7201, 90, 1, 1000, 2),
            ):
                session.add(FireflySyncedSplit(
                    firefly_transaction_id=jid // 10, transaction_journal_id=jid, tx_date=date(2027, month, 19),
                    amount_cents=cents, description="Test item", normalized_description="test item",
                    firefly_source_account_id=source, firefly_expense_account_id=dest, linked_product_id=pid,
                ))
            session.add(PriceRecord(product_id=pid, firefly_account_id=20, recorded_date=date(2027, 1, 1),
                                    paid_price=7, regular_price=7, normalized_unit_price=7, source_type="manual"))
            session.add(PriceRecord(product_id=pid, firefly_account_id=20, recorded_date=date(2027, 1, 19),
                                    paid_price=5, regular_price=5, normalized_unit_price=5, source_type="firefly_sync",
                                    transaction_journal_id=7102, firefly_transaction_id=710))
            session.commit()
        self.assertEqual(stats("01"), (40, 2))

        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        self.assertEqual(stats("01"), (30, 1))
        self.assertEqual(stats("02"), (0, 0))
        self.assertEqual(history(), [("manual", 7), ("receipt", 30)])
        item_stats = next(row for row in self.client.get("/api/v1/analytics/tags").json()["items"]
                          if row["product_id"] == pid)
        self.assertEqual((item_stats["min_unit_price"], item_stats["median_unit_price"],
                          item_stats["latest_unit_price"]), (7, 18.5, 30))
        self.assertEqual(reviews(), 1)

        with Session(self.engine) as session:
            voucher = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 7102)).one()
            voucher.firefly_expense_account_id = 90
            session.commit()
        self.assertEqual(reviews(), 0)
        self.assertEqual(stats("01"), (30, 1))
        self.assertEqual(self.client.get(receipt_url).json(), pushed.json())
        self.assertEqual(pushed.json()["total_amount"], 40)

        with Session(self.engine) as session:
            session.delete(session.get(RefundAccountMapping, 90))
            session.commit()
        self.assertEqual(stats("01"), (40, 2))
        self.assertEqual(history(), [("manual", 7), ("receipt", 10), ("receipt", 30)])
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        with (
            patch("app.api.v1.receipts.firefly_client.create_transaction", side_effect=create_group),
            patch("app.api.v1.receipts.firefly_client.delete_transaction", return_value=None),
        ):
            repushed = self.client.post(receipt_url + "/push-to-firefly", json={"force": True})
        self.assertEqual(repushed.status_code, 200, repushed.text)
        self.assertEqual(stats("01"), (40, 2))
        self.assertEqual(history(), [("manual", 7), ("receipt", 10), ("receipt", 30)])

    def test_retired_push_without_journal_links_never_returns_as_an_imported_purchase(self):
        # The fixture has a legacy receipt and a cached linked purchase in group 900, no line provenance.
        with Session(self.engine) as session:
            receipt = session.exec(select(Receipt).where(Receipt.firefly_transaction_id == 900)).one()
            receipt.source_account_id = 1
            rid = receipt.id
            session.commit()
        with (
            patch("app.api.v1.receipts.firefly_client.get_expense_account", return_value={"attributes": {"active": True}}),
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
            patch("app.api.v1.receipts.firefly_client.delete_transaction", return_value=None),
            patch("app.api.v1.receipts.firefly_client.create_transaction", return_value={"data": {"id": "901"}}),
            patch("app.api.v1.receipts.firefly_client.resolve_expense_account_names", return_value={20: "Store"}),
        ):
            res = self.client.post(f"/api/v1/receipts/{rid}/push-to-firefly", json={"force": True})
        self.assertEqual(res.status_code, 200, res.text)
        stats = self.client.get("/api/v1/analytics/tags?start_date=2026-11-20&end_date=2026-11-20").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (4.8, 1))
        with Session(self.engine) as session:
            self.assertIsNotNone(session.exec(select(FireflySyncedSplit).where(
                FireflySyncedSplit.transaction_journal_id == 9001)).one().linked_product_id)

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_reimbursement_is_not_a_purchase_and_unrelated_manual_price_survives(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        with Session(self.engine) as session:
            product_id = session.exec(select(Product.id).where(Product.name == "Mele Golden 1kg")).one()
            day = date(2027, 2, 1)
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.add(FireflySyncedSplit(
                transaction_journal_id=771, firefly_transaction_id=77, tx_type="transfer",
                tx_date=day, amount_cents=500, description="Settlement", normalized_description="settlement",
                firefly_source_account_id=90, firefly_expense_account_id=1, linked_product_id=product_id,
            ))
            for source, journal, price in (("manual", None, 9), ("firefly_sync", 771, 5)):
                session.add(PriceRecord(
                    product_id=product_id, firefly_account_id=20, recorded_date=day,
                    firefly_transaction_id=77, transaction_journal_id=journal, source_type=source,
                    paid_price=price, regular_price=price, normalized_unit_price=price,
                ))
            session.commit()

        stats = self.client.get("/api/v1/analytics/tags?start_date=2027-02-01&end_date=2027-02-28").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (0, 0))
        item = next(i for i in stats["items"] if i["product_id"] == product_id)
        self.assertEqual((item["min_unit_price"], item["median_unit_price"], item["latest_unit_price"]), (9, 9, 9))
        history = self.client.get(f"/api/v1/prices/history/{product_id}").json()
        self.assertEqual([(r["source_type"], r["paid_price"]) for r in history["records"]], [("manual", 9)])


if __name__ == "__main__":
    unittest.main()

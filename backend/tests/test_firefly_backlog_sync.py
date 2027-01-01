import json
import sqlite3
import tempfile
import threading
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx2
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.exc import DBAPIError, OperationalError, SQLAlchemyError
from sqlalchemy.orm import selectinload
from sqlalchemy.pool import StaticPool
from sqlmodel import SQLModel, Session, col, select

from app.core.config import settings
from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncJob, FireflySyncState, FireflySyncedSplit
from app.models.price import PriceRecord, SplitMergeGroup
from app.models.product import ItemFireflyAlias, Product
from app.models.receipt import PartialRefundDecision, Receipt, ReceiptAttachment, ReceiptItem, ReceiptItemJournal, RetiredReceiptPush
from app.models.tag import ProductTagLink, Tag, TagImplication
from app.services import firefly_deletions
from app.services.firefly import FireflyClient
from app.services.refund_accounts import read_sync_journals


class FireflyBacklogSyncTests(unittest.TestCase):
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
        self.addCleanup(self.engine.dispose)
        self.addCleanup(app.dependency_overrides.clear)
        self.enterContext(patch("app.main.engine", self.engine))
        self.enterContext(patch("app.main.run_db_migrations"))
        self.client = self.enterContext(TestClient(app))

        with Session(self.engine) as session:
            t_fruit = Tag(name="Frutta", firefly_tag_id=10)
            t_apples = Tag(name="Mele", firefly_tag_id=11)
            t_bio = Tag(name="Bio", firefly_tag_id=12)
            session.add_all([t_fruit, t_apples, t_bio])
            session.commit()
            for t in (t_fruit, t_apples, t_bio):
                session.refresh(t)
            session.add(TagImplication(child_tag_id=t_apples.id, parent_tag_id=t_fruit.id))
            session.commit()

            prod = Product(
                name="Mele Rosse Bio",
                sale_mode="packaged",
                pack_count=1,
                unit_size=600.0,
                default_unit="g",
                package_size=600.0,
                firefly_category_id=1,
                firefly_category_name="Groceries",
            )
            session.add(prod)
            session.commit()
            session.refresh(prod)
            session.add_all(
                [
                    ProductTagLink(product_id=prod.id, tag_id=t_apples.id),
                    ProductTagLink(product_id=prod.id, tag_id=t_bio.id),
                ]
            )
            session.commit()
            self.product_id = prod.id
            self.tag_ids = {"Frutta": t_fruit.id, "Mele": t_apples.id, "Bio": t_bio.id}

    def tearDown(self):
        pass

    def use_firefly_transport(self, handler):
        remote = FireflyClient(
            base_url="http://firefly.test", token="test",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        self.enterContext(patch("app.api.v1.firefly_sync.firefly_client", remote))
        self.addCleanup(self.client.portal.call, remote.aclose)
        return remote

    @staticmethod
    def group(group_id, *rows):
        return {"id": str(group_id), "attributes": {"transactions": [
            {"transaction_journal_id": str(jid), "type": kind, "source_id": str(src),
             "destination_id": str(dest), "description": f"Item {jid}",
             "date": "2021-01-03T08:30:00-10:00", "amount": "5.00"}
            for jid, kind, src, dest in rows
        ]}}

    def test_refund_incremental_reads_two_global_pages_and_replays_old_edits(self):
        # The previous scan began on Jan 2 UTC, still Jan 1 in Firefly (-10).
        cursor = datetime(2026, 1, 2, 0, 5, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=cursor, last_incremental_sync_at=cursor,
                                         modification_scan_started_at=cursor, high_watermark_date=cursor.date()))
            session.add_all([RefundAccountMapping(liability_account_id=90+i, store_account_id=20+i,
                                                  history_status="completed") for i in range(20)])
            session.add(FireflySyncedSplit(transaction_journal_id=551, firefly_transaction_id=55,
                        tx_date=date(2021, 1, 3), amount_cents=500, description="Item 551",
                        normalized_description="item 551", firefly_expense_account_id=20,
                        linked_product_id=self.product_id, is_ignored=True))
            session.commit()

        calls = []
        dest, kind, failure = 90, "transfer", "http"
        scan_start = datetime(2026, 1, 2, 10, 1, tzinfo=timezone.utc)
        clock = self.enterContext(patch("app.api.v1.firefly_sync.datetime", wraps=datetime))
        clock.now.side_effect = lambda tz: scan_start.astimezone(tz)

        def handler(req):
            self.assertEqual(req.method, "GET")
            page = int(req.url.params["page"])
            if req.url.path == "/api/v1/transactions":
                self.assertEqual(req.url.params["start"], "2025-12-26")
                return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})
            self.assertEqual(req.url.path, "/api/v1/search/transactions")
            calls.append((page, req.url.params["query"]))
            if page == 2 and failure == "http":
                return httpx2.Response(503)
            data = ([self.group(55, (551, kind, 1, dest))] if page == 1 else [
                self.group(55, (552, "withdrawal", 1, 20)),
                self.group(56, (560, "transfer", 90, 1)),
                self.group(57, (570, "transfer", 2, 3)),
            ])
            for group in data:
                # The edit is at midnight on Firefly's calendar, years after purchase.
                group["attributes"]["updated_at"] = "2026-01-02T00:00:00-10:00"
            if failure == "bad direction" and page == 2:
                del data[-1]["attributes"]["transactions"][0]["source_id"]
            if failure == "bad amount" and page == 2:
                data[1]["attributes"]["transactions"][0]["amount"] = "n/a"
            return httpx2.Response(200, json={"data": data, "meta": {"pagination": {
                "current_page": page, "total_pages": 2, "total": 5 if failure == "short" else 4,
            }}})

        self.use_firefly_transport(handler)
        sync = "/api/v1/firefly-sync/transactions"
        for failure in ("http", "short", "bad direction", "bad amount"):
            self.assertEqual(self.client.post(sync).status_code, 502)
            with Session(self.engine) as session:
                cached = session.exec(select(FireflySyncedSplit)).one()
                self.assertEqual(cached.firefly_expense_account_id, 20)
                self.assertEqual(session.get(FireflySyncState, 1).modification_scan_started_at, cursor)

        failure = None
        for dest, kind in [(90, "transfer"), (20, "withdrawal"), (20, "withdrawal")]:
            result = self.client.post(sync)
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["splits_upserted"], 3)
            with Session(self.engine) as session:
                rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
                self.assertEqual(set(rows), {551, 552, 560})
                self.assertEqual(rows[551].tx_type, kind)
                self.assertEqual(rows[551].firefly_expense_account_id, dest)
                self.assertEqual(rows[551].linked_product_id, self.product_id)
                self.assertTrue(rows[551].is_ignored)
                self.assertEqual(rows[560].firefly_source_account_id, 90)
                self.assertEqual(session.get(FireflySyncState, 1).modification_scan_started_at, scan_start)
            scan_start += timedelta(days=1)
        self.assertEqual([p for p, q in calls], [1, 2] * 7)
        self.assertEqual({q for p, q in calls[:-2]}, {"updated_at_after:2025-12-31"})
        self.assertEqual(calls[-1], (2, "updated_at_after:2026-01-01"))

    def test_full_refund_sync_recovers_missing_known_journals_before_seeding_cursor(self):
        before = datetime(2024, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=before))
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20,
                                             history_status="failed", history_error="unavailable"))
            session.add(FireflySyncedSplit(transaction_journal_id=551, firefly_transaction_id=55,
                        tx_date=before.date(), amount_cents=100, description="Old", normalized_description="old",
                        firefly_expense_account_id=90))
            session.commit()
        missing = True
        def handler(req):
            path = req.url.path
            if path == "/api/v1/transactions/55":
                if missing:
                    return httpx2.Response(503)
                return httpx2.Response(200, json={"data": self.group(55, (551, "transfer", 1, 3))})
            if path == "/api/v1/transactions/56":
                return httpx2.Response(200, json={"data": self.group(56, (561, "transfer", 90, 1),
                                                                     (562, "withdrawal", 1, 20))})
            self.assertIn(path, ["/api/v1/transactions", "/api/v1/accounts/90/transactions"])
            data = ([] if path == "/api/v1/transactions" else [self.group(56, (561, "transfer", 90, 1))])
            return httpx2.Response(200, json={"data": data, "meta": {"pagination": {"total_pages": 1}}})
        self.use_firefly_transport(handler)
        sync = "/api/v1/firefly-sync/transactions"
        self.assertEqual(self.client.post(sync).json()["status"], "requires_full_sync")
        self.assertEqual(self.client.post(sync + "?mode=full").status_code, 502)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(FireflySyncState, 1).modification_scan_started_at)
            self.assertEqual(session.exec(select(FireflySyncedSplit)).one().firefly_expense_account_id, 90)
            self.assertEqual(session.get(RefundAccountMapping, 90).history_status, "failed")
        missing = False
        result = self.client.post(sync + "?mode=full")
        self.assertEqual(result.status_code, 200, result.text)
        with Session(self.engine) as session:
            self.assertIsNotNone(session.get(FireflySyncState, 1).modification_scan_started_at)
            mapping = session.get(RefundAccountMapping, 90)
            self.assertEqual(mapping.history_status, "completed")
            self.assertIsNone(mapping.history_error)
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual(set(rows), {551, 561, 562})
            self.assertEqual(rows[551].firefly_expense_account_id, 3)

    def test_history_and_full_sync_do_not_refetch_a_confirmed_deleted_receipt_group(self):
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, firefly_transaction_id=56)
            session.add(receipt)
            session.flush()
            session.add(RetiredReceiptPush(receipt_id=receipt.id, firefly_transaction_id=55))
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.add(FireflySyncedSplit(transaction_journal_id=551, firefly_transaction_id=55,
                        tx_date=date(2026, 1, 21), amount_cents=500, description="Old", normalized_description="old",
                        firefly_expense_account_id=90))
            session.commit()

        def handler(req):
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(404)
            if req.url.path == "/api/v1/transactions/56":
                return httpx2.Response(200, json={"data": self.group(56, (561, "transfer", 1, 3))})
            self.assertIn(req.url.path, ["/api/v1/transactions", "/api/v1/accounts/90/transactions"])
            return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})

        remote = self.use_firefly_transport(handler)
        with patch("app.services.refund_accounts.firefly_client", remote):
            for url in ("/api/v1/accounts/refund-mappings/90/history", "/api/v1/firefly-sync/transactions?mode=full"):
                with self.subTest(url=url):
                    result = self.client.post(url)
                    self.assertEqual(result.status_code, 200, result.text)
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(FireflySyncedSplit.transaction_journal_id)).one(), 551)

    def test_history_read_404_mirrors_the_receipt_and_every_cached_journal_of_the_group(self):
        root = self.attachment_storage({"aa/photo.jpg": b"photo"})
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10, firefly_transaction_id=56)
            session.add(receipt)
            session.flush()
            session.add(self.attachment(receipt.id, "aa/photo.jpg"))
            # 561 was redirected to the refund account; 562 stays outside its history scope.
            for jid, gid, dest in [(561, 56, 90), (562, 56, 20), (571, 57, 20)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=gid, tx_type="withdrawal",
                    tx_date=day, amount_cents=500, description=f"Item {jid}", normalized_description=f"item {jid}",
                    firefly_source_account_id=1, firefly_expense_account_id=dest,
                ))
                session.add(PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                    transaction_journal_id=jid, source_type="firefly_sync", paid_price=5, regular_price=5,
                ))
                if gid == 56:
                    line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id,
                                       paid_price=5, regular_price=5, line_total=5)
                    session.add(line)
                    session.flush()
                    session.add(PriceRecord(
                        receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20,
                        recorded_date=day, source_type="receipt", paid_price=5, regular_price=5,
                    ))
                    session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=line.id,
                                                   firefly_transaction_id=gid))
            session.commit()

        def stored():
            with Session(self.engine) as session:
                return (
                    {s.transaction_journal_id: s.model_dump() for s in session.exec(select(FireflySyncedSplit))},
                    {p.id: p.model_dump() for p in session.exec(select(PriceRecord))},
                    {l.transaction_journal_id: l.model_dump() for l in session.exec(select(ReceiptItemJournal))},
                    {r.id: r.model_dump() for r in session.exec(select(Receipt))},
                    {i.id: i.model_dump() for i in session.exec(select(ReceiptItem))},
                )

        reread = httpx2.Response(503)

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions/56":
                return reread
            self.assertEqual(req.url.path, "/api/v1/accounts/90/transactions")
            return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})

        remote = self.use_firefly_transport(handler)
        initial = stored()
        url = "/api/v1/accounts/refund-mappings/90/history"
        with patch("app.services.refund_accounts.firefly_client", remote):
            self.assertEqual(self.client.post(url).status_code, 502)
            self.assertEqual(stored(), initial)
            self.assertEqual((root / "aa/photo.jpg").read_bytes(), b"photo")
            with Session(self.engine) as session:
                self.assertEqual(session.get(RefundAccountMapping, 90).history_status, "failed")

            reread = httpx2.Response(404)
            result = self.client.post(url)
        self.assertEqual(result.status_code, 200, result.text)
        splits, prices, links, receipts, items = initial
        self.assertEqual(stored(), (
            {571: splits[571]},
            {pid: row for pid, row in prices.items() if row["transaction_journal_id"] == 571},
            {},
            {},
            {},
        ))
        self.assertFalse((root / "aa/photo.jpg").exists())
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(ReceiptAttachment)).all(), [])

    def test_legacy_refund_choice_is_scoped_persistent_and_idempotent(self):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=18, firefly_transaction_id=55)
            other = Receipt(firefly_account_id=20, purchase_date=date(2026, 1, 22), total_amount=5)
            session.add_all([receipt, other])
            session.flush()
            ids = []
            for parent, paid in [(receipt, 5), (receipt, 5), (receipt, 8), (other, 5)]:
                item = ReceiptItem(receipt_id=parent.id, product_id=self.product_id, paid_price=paid,
                                   regular_price=paid, line_total=paid)
                session.add(item)
                session.flush()
                ids.append(item.id)
                session.add(PriceRecord(product_id=self.product_id, firefly_account_id=20, recorded_date=parent.purchase_date,
                                        paid_price=paid, regular_price=paid, quantity=1, package_size=1,
                                        normalized_unit_price=paid, source_type="receipt"))
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()

        destination = 90
        def remote_group():
            group = self.group(55, (551, "transfer", 1, destination), (552, "withdrawal", 1, 20),
                               (553, "withdrawal", 1, 20))
            for split, amount in zip(group["attributes"]["transactions"], ("5", "5", "8"), strict=True):
                split.update(description="Mele Rosse Bio", date=day.isoformat(), amount=amount)
            return group

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(200, json={"data": remote_group()})
            self.assertIn(req.url.path, ["/api/v1/transactions", "/api/v1/accounts/90/transactions"])
            return httpx2.Response(200, json={"data": [remote_group()], "meta": {"pagination": {"total_pages": 1}}})

        self.use_firefly_transport(handler)
        self.enterContext(patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", return_value={20: "Store"}))
        sync = "/api/v1/firefly-sync/transactions?mode=full"
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        def assert_kept(spend, count, prices):
            stats = self.client.get(f"/api/v1/analytics/tags?start_date={day}&end_date={day}").json()
            self.assertEqual((stats["total_spend"], stats["total_purchases"]), (spend, count))
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            self.assertEqual(sorted(r["paid_price"] for r in history if r["recorded_date"] == str(day)), prices)
            self.assertEqual([r["paid_price"] for r in history if r["recorded_date"] != str(day)], [5])

        res = self.client.post(sync)
        self.assertEqual(res.status_code, 200, res.text)
        assert_kept(8, 1, [8])
        case, = self.client.get(queue).json()["items"]
        self.assertEqual((case["kind"], case["journal_ids"], case["store_account_id"]), ("ambiguous_receipt", [551], 20))
        self.assertEqual({c["receipt_item_id"] for c in case["candidates"]}, set(ids[:2]))
        self.assertEqual(self.client.get(queue + "?offset=1&limit=1").json(), {"total": 1, "items": []})
        for invalid in ids[2:]:
            self.assertEqual(self.client.put(queue + "/551", json={"receipt_item_id": invalid}).status_code, 409)
        assert_kept(8, 1, [8])
        for _ in range(2):
            res = self.client.put(queue + "/551", json={"receipt_item_id": ids[1]})
            self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self.client.put(queue + "/551", json={"receipt_item_id": ids[0]}).status_code, 409)
        self.assertEqual(self.client.get(queue).json()["total"], 0)
        self.assertEqual(self.client.post(sync).status_code, 200)
        assert_kept(13, 2, [5, 8])
        destination = 20
        self.assertEqual(self.client.post(sync).status_code, 200)
        assert_kept(18, 3, [5, 5, 8])
        self.assertEqual(self.client.put(queue + "/551", json={"receipt_item_id": ids[1]}).status_code, 409)
        destination = 90
        self.assertEqual(self.client.post(sync).status_code, 200)
        assert_kept(13, 2, [5, 8])

    def test_description_derived_product_link_does_not_choose_between_homonyms(self):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            homonym = Product(name="Mele Rosse Bio")
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10, firefly_transaction_id=55)
            session.add_all([homonym, receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            pids = {self.product_id, homonym.id}
            for pid in pids:
                session.add(ReceiptItem(receipt_id=receipt.id, product_id=pid, paid_price=5, line_total=5))
            session.add(FireflySyncedSplit(transaction_journal_id=551, firefly_transaction_id=55, tx_date=day,
                        amount_cents=500, description="Mele Rosse Bio", normalized_description="mele rosse bio",
                        firefly_expense_account_id=90, linked_product_id=homonym.id))
            session.commit()
        case, = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual({c["product_id"] for c in case["candidates"]}, pids)

    def test_identical_legacy_lines_on_different_payment_legs_are_not_assigned_by_position(self):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10,
                              payment_mode="split_vouchers", voucher_count=1, voucher_unit_value=5,
                              firefly_voucher_transaction_id=55, firefly_transaction_id=56)
            session.add_all([receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            lines = [ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=5,
                                 regular_price=regular, line_total=5) for regular in (5, 6)]
            session.add_all(lines)
            session.flush()
            first, second = [line.id for line in lines]
            for gid in (55, 56):
                session.add(FireflySyncedSplit(transaction_journal_id=gid * 10, firefly_transaction_id=gid,
                            tx_date=day, amount_cents=500, description="Mele Rosse Bio", normalized_description="mele rosse bio",
                            firefly_expense_account_id=90, linked_product_id=self.product_id))
            session.commit()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        cases = self.client.get(queue).json()["items"]
        self.assertEqual([c["journal_ids"] for c in cases], [[550], [560]])
        for case in cases:
            self.assertEqual({c["receipt_item_id"] for c in case["candidates"]}, {first, second})
        res = self.client.put(queue + "/550", json={"receipt_item_id": second})
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self.client.get(queue).json()["items"], [])
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (0, 0))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_returned_journals_are_reversibly_excluded_from_history_and_spend(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        purchase_day = date(2026, 1, 21)
        with Session(self.engine) as session:
            for jid, euros, destination in [(551, 8, 20), (552, 5, 90)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=purchase_day,
                    amount_cents=euros * 100, description="Item", normalized_description="item",
                    firefly_expense_account_id=destination, linked_product_id=self.product_id,
                ))
                session.add(PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=purchase_day,
                    transaction_journal_id=jid, firefly_transaction_id=55, source_type="firefly_sync",
                    unit="pcs", quantity=1, paid_price=euros, regular_price=euros,
                    normalized_unit_price=euros, normalized_regular_price=euros,
                ))
            session.commit()

        def assert_purchases(prices, minimum, median, latest):
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()
            self.assertEqual([r["paid_price"] for r in history["records"]], prices)
            if prices:
                analysis = history["analysis"]
                for key, expected in (("current_price", latest), ("all_time_low", minimum),
                                      ("baseline_regular_price", median), ("normalized_current_price", latest),
                                      ("normalized_all_time_low", minimum), ("normalized_baseline_regular_price", median)):
                    self.assertEqual(analysis[key], expected, key)
            else:
                self.assertIsNone(history["analysis"])
            for dates in ({}, {"start_date": "2026-01-01", "end_date": "2026-01-31"}):
                stats = self.client.get("/api/v1/analytics/tags", params=dates).json()
                self.assertEqual((stats["total_spend"], stats["total_purchases"]), (sum(prices), len(prices)))
                item, = stats["items"]
                self.assertEqual((item["total_spend"], item["purchase_count"]), (sum(prices), len(prices)))
                self.assertEqual((item["min_unit_price"], item["median_unit_price"], item["latest_unit_price"]),
                                 (minimum, median, latest))

        assert_purchases([8, 5], 5, 6.5, 5)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        assert_purchases([8], 8, 8, 8)
        with Session(self.engine) as session:
            sibling = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            sibling.firefly_expense_account_id = 90
            sibling.tx_type = "transfer"
            session.commit()
        assert_purchases([], None, None, None)
        self.assertEqual(self.client.delete("/api/v1/accounts/refund-mappings/90").status_code, 204)
        assert_purchases([8, 5], 5, 6.5, 5)

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_imported_line_returned_in_january_and_reimbursed_in_february(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        with Session(self.engine) as session:
            for jid, euros, kind, source, destination, day in [
                (551, 30, "withdrawal", 1, 20, date(2026, 1, 21)),
                (552, 10, "withdrawal", 1, 90, date(2026, 1, 21)),
                (561, 10, "deposit", 90, 1, date(2026, 2, 10)),
            ]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_type=kind, tx_date=day,
                    amount_cents=euros * 100, description="Item", normalized_description="item",
                    firefly_source_account_id=source, firefly_expense_account_id=destination,
                    linked_product_id=self.product_id if kind == "withdrawal" else None,
                ))
                if kind == "withdrawal":
                    session.add(PriceRecord(
                        product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                        transaction_journal_id=jid, firefly_transaction_id=55, source_type="firefly_sync",
                        paid_price=euros, regular_price=euros, normalized_unit_price=euros,
                    ))
            session.commit()

        def month(number):
            stats = self.client.get("/api/v1/analytics/tags", params={
                "start_date": f"2026-{number}-01", "end_date": f"2026-{number}-28"}).json()
            return stats["total_spend"], stats["total_purchases"]

        def prices():
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            return sorted(r["paid_price"] for r in history)

        self.assertEqual((month("01"), month("02"), prices()), ((40, 2), (0, 0), [10, 30]))
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        self.assertEqual((month("01"), month("02"), prices()), ((30, 1), (0, 0), [30]))
        self.assertEqual(self.client.delete("/api/v1/accounts/refund-mappings/90").status_code, 204)
        self.assertEqual((month("01"), month("02"), prices()), ((40, 2), (0, 0), [10, 30]))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_historical_partial_refund_holds_the_purchase_out_until_reviewed(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            # Linked as one EUR 10 purchase, then split in Firefly into EUR 7 kept + EUR 3 refunded.
            for jid, euros, destination, product in [(551, 7, 20, self.product_id), (552, 3, 90, None)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=euros * 100,
                    description="Item", normalized_description="item", firefly_source_account_id=1,
                    firefly_expense_account_id=destination, linked_product_id=product,
                ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                transaction_journal_id=551, firefly_transaction_id=55, source_type="firefly_sync",
                unit="pcs", quantity=1, paid_price=10, regular_price=10, normalized_unit_price=10,
            ))
            session.commit()

        case, = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual((case["kind"], case["journal_ids"], case["amount"], case["store_account_id"]),
                         ("partial_refund", [552], 3, 20))
        candidate, = case["candidates"]
        self.assertEqual(
            (candidate["purchase_journal_id"], candidate["receipt_item_id"], candidate["product_id"],
             candidate["product_name"], candidate["line_total"], candidate["checkout_paid_price"],
             candidate["net_paid_price"]),
            (551, None, self.product_id, "Mele Rosse Bio", 7, 10, 7),
        )
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (0, 0))
        self.assertEqual(self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"], [])
        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog").json()["refund_review_count"], 1)

    def test_historical_refund_without_a_kept_linked_purchase_raises_no_partial_case(self):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            merge = SplitMergeGroup(product_id=self.product_id)
            session.add(merge)
            session.flush()
            for jid, euros, destination, product, ignored, merge_id in [
                # V1 full return: the refunded split itself is linked.
                (611, 7, 20, self.product_id, False, None), (612, 3, 90, self.product_id, False, None),
                # The refunded split is ignored.
                (621, 7, 20, self.product_id, False, None), (622, 3, 90, None, True, None),
                # No linked purchase stays at the store.
                (631, 7, 20, None, False, None), (632, 3, 90, None, False, None),
                # The only purchase at the store is part of a voucher/card merge.
                (641, 7, 20, self.product_id, False, merge.id), (642, 3, 90, None, False, None),
            ]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_date=day,
                    amount_cents=euros * 100, description="Item", normalized_description="item",
                    firefly_source_account_id=1, firefly_expense_account_id=destination,
                    linked_product_id=product, is_ignored=ignored, merge_group_id=merge_id,
                ))
            session.commit()

        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"], [])

    def test_historical_partial_refund_answer_is_idempotent_persistent_and_reversible(self):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.add(FireflySyncedSplit(
                transaction_journal_id=551, firefly_transaction_id=55, tx_date=day, amount_cents=700,
                description="Item 551", normalized_description="item 551", firefly_source_account_id=1,
                firefly_expense_account_id=20, linked_product_id=self.product_id,
            ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                transaction_journal_id=551, firefly_transaction_id=55, source_type="firefly_sync",
                unit="pcs", quantity=1, paid_price=10, regular_price=10, normalized_unit_price=10,
            ))
            session.commit()

        destination = 90
        def remote_group():
            group = self.group(55, (551, "withdrawal", 1, 20), (552, "transfer", 1, destination))
            for split, amount in zip(group["attributes"]["transactions"], ("7", "3"), strict=True):
                split.update(date=day.isoformat(), amount=amount)
            return group

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(200, json={"data": remote_group()})
            return httpx2.Response(200, json={"data": [remote_group()], "meta": {"pagination": {
                "current_page": 1, "total_pages": 1, "total": 2}}})

        self.use_firefly_transport(handler)
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        answer = queue + "/552/partial-refund"

        def sync(mode):
            if mode == "incremental":
                with Session(self.engine) as session:
                    state = session.get(FireflySyncState, 1)
                    state.last_full_sync_at = datetime.now(timezone.utc) - timedelta(hours=1)
                    state.last_incremental_sync_at = None
                    session.commit()
            res = self.client.post(f"/api/v1/firefly-sync/transactions?mode={mode}")
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["status"], "synced", res.text)

        def assert_kept(spend, count, cases):
            stats = self.client.get("/api/v1/analytics/tags").json()
            self.assertEqual((stats["total_spend"], stats["total_purchases"]), (spend, count))
            self.assertEqual([c["kind"] for c in self.client.get(queue).json()["items"]], cases)

        sync("full")
        assert_kept(0, 0, ["partial_refund"])
        for invalid in ({}, {"purchase_journal_id": 551}, {"basis": "net"},
                        {"purchase_journal_id": 551, "basis": "list"},
                        {"purchase_journal_id": 551, "basis": "net", "none_of_these": True},
                        {"none_of_these": False}, {"receipt_item_id": 1},
                        {"receipt_item_id": 1, "purchase_journal_id": 551, "basis": "net"}):
            self.assertEqual(self.client.put(answer, json=invalid).status_code, 422, invalid)
        self.assertEqual(self.client.put(answer, json={"receipt_item_id": 1, "basis": "net"}).status_code, 409)
        self.assertEqual(self.client.put(queue + "/999/partial-refund",
                                         json={"purchase_journal_id": 551, "basis": "net"}).status_code, 404)
        for stale in (552, 553):
            self.assertEqual(self.client.put(answer, json={"purchase_journal_id": stale, "basis": "net"}).status_code, 409)
        self.assertEqual(self.client.put(queue + "/551/partial-refund",
                                         json={"purchase_journal_id": 551, "basis": "net"}).status_code, 409)
        assert_kept(0, 0, ["partial_refund"])

        for _ in range(2):
            res = self.client.put(answer, json={"purchase_journal_id": 551, "basis": "checkout"})
            self.assertEqual(res.status_code, 204, res.text)
        assert_kept(7, 1, [])
        for competing in ({"purchase_journal_id": 551, "basis": "net"}, {"none_of_these": True}):
            self.assertEqual(self.client.put(answer, json=competing).status_code, 409, competing)
        for mode in ("incremental", "full"):
            sync(mode)
            assert_kept(7, 1, [])

        # Moved back to the store: the answer stops applying and the EUR 3 split is ordinary.
        destination = 20
        sync("full")
        assert_kept(7, 1, [])
        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog").json()["total_unassociated"], 1)
        self.assertEqual(self.client.put(answer, json={"purchase_journal_id": 551, "basis": "checkout"}).status_code, 409)
        with Session(self.engine) as session:
            saved = session.get(PartialRefundDecision, 552)
            self.assertEqual((saved.kind, saved.purchase_journal_id, saved.basis), ("refund", 551, "checkout"))
        destination = 90
        sync("full")
        assert_kept(7, 1, [])

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_historical_none_of_these_restores_the_purchase_next_to_a_returned_item(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for jid, euros, destination, product in [(551, 30, 20, self.product_id), (552, 10, 90, None)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=euros * 100,
                    description="Item", normalized_description="item", firefly_source_account_id=1,
                    firefly_expense_account_id=destination, linked_product_id=product,
                ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                transaction_journal_id=551, firefly_transaction_id=55, source_type="firefly_sync",
                unit="pcs", quantity=1, paid_price=30, regular_price=30, normalized_unit_price=30,
            ))
            session.commit()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"

        def assert_kept(spend, count, prices):
            stats = self.client.get("/api/v1/analytics/tags").json()
            self.assertEqual((stats["total_spend"], stats["total_purchases"]), (spend, count))
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            self.assertEqual([r["paid_price"] for r in history], prices)

        case, = self.client.get(queue).json()["items"]
        self.assertEqual([c["purchase_journal_id"] for c in case["candidates"]], [551])
        assert_kept(0, 0, [])
        res = self.client.put(queue + "/552/partial-refund", json={"none_of_these": True})
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self.client.get(queue).json()["items"], [])
        assert_kept(30, 1, [30])

        destination = 90

        def handler(req):
            self.assertEqual(req.method, "GET")
            group = self.group(55, (551, "withdrawal", 1, 20), (552, "transfer", 1, destination))
            for split, amount in zip(group["attributes"]["transactions"], ("30", "10"), strict=True):
                split.update(date=day.isoformat(), amount=amount)
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(200, json={"data": group})
            return httpx2.Response(200, json={"data": [group], "meta": {"pagination": {
                "current_page": 1, "total_pages": 1, "total": 2}}})

        self.use_firefly_transport(handler)
        sync = "/api/v1/firefly-sync/transactions"
        for mode in ("full", "incremental"):
            if mode == "incremental":
                with Session(self.engine) as session:
                    state = session.get(FireflySyncState, 1)
                    state.last_full_sync_at = datetime.now(timezone.utc) - timedelta(hours=1)
                    state.last_incremental_sync_at = None
                    session.commit()
            self.assertEqual(self.client.post(sync, params={"mode": mode}).json()["status"], "synced")
            self.assertEqual(self.client.get(queue).json()["items"], [])
            assert_kept(30, 1, [30])
        # Back at the store, the answer stops applying: the EUR 10 split is a new unlinked split.
        destination = 20
        self.assertEqual(self.client.post(sync, params={"mode": "full"}).json()["status"], "synced")
        self.assertEqual(self.client.get(queue).json()["items"], [])
        assert_kept(30, 1, [30])
        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog").json()["total_unassociated"], 1)
        self.assertEqual(self.client.put(queue + "/552/partial-refund", json={"none_of_these": True}).status_code, 409)
        with Session(self.engine) as session:
            self.assertEqual(session.get(PartialRefundDecision, 552).kind, "none")
        destination = 90
        self.assertEqual(self.client.post(sync, params={"mode": "full"}).json()["status"], "synced")
        self.assertEqual(self.client.get(queue).json()["items"], [])
        assert_kept(30, 1, [30])

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_historical_partial_refund_price_follows_the_basis_wherever_it_is_read(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        per_kg = {10: 16.667, 7: 11.667}
        # The price stored at link time is 10 when linked before the split and 7 when linked after.
        for basis, stored, expected in [("checkout", 10, 10), ("net", 10, 7), ("checkout", 7, 10), ("net", 7, 7)]:
            with self.subTest(basis=basis, stored=stored):
                with Session(self.engine) as session:
                    for model in (PartialRefundDecision, PriceRecord, FireflySyncedSplit, RefundAccountMapping):
                        for row in session.exec(select(model)):
                            session.delete(row)
                    session.flush()
                    session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
                    for jid, cents, destination, product, name in [(551, 700, 20, self.product_id, "Item 551"),
                                                                    (552, 300, 90, None, "Refund")]:
                        session.add(FireflySyncedSplit(
                            transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=cents,
                            description=name, normalized_description=name.lower(), firefly_source_account_id=1,
                            firefly_expense_account_id=destination, linked_product_id=product,
                        ))
                    session.add(PriceRecord(
                        product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                        transaction_journal_id=551, firefly_transaction_id=55, source_type="firefly_sync",
                        unit="g", package_size=600, quantity=1, paid_price=stored, regular_price=stored,
                        normalized_unit_price=per_kg[stored], normalized_regular_price=per_kg[stored],
                        verification_status="needs_review",
                    ))
                    session.commit()

                res = self.client.put(queue + "/552/partial-refund", json={"purchase_journal_id": 551, "basis": basis})
                self.assertEqual(res.status_code, 204, res.text)

                history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()
                record, = history["records"]
                self.assertEqual(
                    (record["paid_price"], record["regular_price"], record["normalized_unit_price"],
                     record["normalized_regular_price"]),
                    (expected, expected, per_kg[expected], per_kg[expected]))
                analysis = history["analysis"]
                self.assertEqual(
                    (analysis["current_price"], analysis["regular_price"], analysis["all_time_low"],
                     analysis["normalized_current_price"], analysis["normalized_all_time_low"],
                     analysis["normalized_baseline_regular_price"]),
                    (expected, expected, expected, per_kg[expected], per_kg[expected], per_kg[expected]))
                stats = self.client.get("/api/v1/analytics/tags").json()
                self.assertEqual((stats["total_spend"], stats["total_purchases"]), (7, 1))
                item, = stats["items"]
                self.assertEqual((item["min_unit_price"], item["median_unit_price"], item["latest_unit_price"]),
                                 (per_kg[expected],) * 3)

                # Editing views and the database keep the stored observation.
                attention, = self.client.get("/api/v1/firefly-sync/backlog/attention").json()["items"]
                self.assertEqual((attention["paid_price"], attention["normalized_unit_price"]), (stored, per_kg[stored]))
                drill = self.client.get("/api/v1/firefly-sync/backlog/splits",
                                        params={"normalized_description": "item 551", "status": "linked"}).json()
                split, = drill["unchained_stores"][0]["splits"]
                self.assertEqual((split["price_record"]["paid_price"], split["price_record"]["normalized_unit_price"]),
                                 (stored, per_kg[stored]))
                with Session(self.engine) as session:
                    saved = session.exec(select(PriceRecord)).one()
                    self.assertEqual(
                        (saved.paid_price, saved.regular_price, saved.normalized_unit_price, saved.normalized_regular_price),
                        (stored, stored, per_kg[stored], per_kg[stored]))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_historical_item_refunded_at_checkout_and_net_shows_and_records_checkout_minus_net(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for jid, cents, destination, product in [(551, 600, 20, self.product_id), (552, 300, 90, None),
                                                     (553, 100, 90, None)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=cents,
                    description="Item", normalized_description="item", firefly_source_account_id=1,
                    firefly_expense_account_id=destination, linked_product_id=product,
                ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                transaction_journal_id=551, firefly_transaction_id=55, source_type="firefly_sync",
                unit="pcs", quantity=1, paid_price=10, regular_price=10, normalized_unit_price=10,
            ))
            session.commit()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"

        def kept():
            stats = self.client.get("/api/v1/analytics/tags").json()
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            return stats["total_spend"], stats["total_purchases"], [r["paid_price"] for r in history]

        def offered():
            items = self.client.get(queue).json()["items"]
            return {item["journal_ids"][0]: [(c["purchase_journal_id"], c["checkout_paid_price"], c["net_paid_price"])
                                             for c in item["candidates"]] for item in items}

        self.assertEqual(kept(), (0, 0, []))
        # Until answered, the other refund of the only candidate counts at checkout.
        self.assertEqual(offered(), {552: [(551, 10, 7)], 553: [(551, 10, 9)]})
        res = self.client.put(queue + "/552/partial-refund", json={"purchase_journal_id": 551, "basis": "checkout"})
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(kept(), (0, 0, []))
        self.assertEqual(offered(), {553: [(551, 10, 9)]})
        res = self.client.put(queue + "/553/partial-refund", json={"purchase_journal_id": 551, "basis": "net"})
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(kept(), (6, 1, [9]))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_receipt_line_partial_refund_holds_only_that_line_out_until_reviewed(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=18, firefly_transaction_id=55)
            session.add_all([receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            receipt_id, lines = receipt.id, {}
            for jid, euros in [(551, 10), (552, 8)]:
                item = ReceiptItem(receipt_id=receipt_id, product_id=self.product_id, paid_price=euros,
                                   regular_price=euros, line_total=euros)
                session.add(item)
                session.flush()
                lines[jid] = item.id
                session.add(PriceRecord(receipt_item_id=item.id, product_id=self.product_id, firefly_account_id=20,
                                        recorded_date=day, paid_price=euros, regular_price=euros, quantity=1,
                                        normalized_unit_price=euros, source_type="receipt"))
                session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=item.id,
                                               firefly_transaction_id=55, expected_line_journals=1))
            # The EUR 10 line's split is edited in Firefly into EUR 7 kept plus a new EUR 3 refunded split.
            for jid, cents, destination in [(551, 700, 20), (552, 800, 20), (553, 300, 90)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=cents,
                    description="Mele Rosse Bio", normalized_description="mele rosse bio",
                    firefly_source_account_id=1, firefly_expense_account_id=destination,
                ))
            session.commit()

        case, = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual((case["kind"], case["journal_ids"], case["amount"], case["store_account_id"], case["receipt_id"]),
                         ("partial_refund", [553], 3, 20, receipt_id))
        candidate, = case["candidates"]
        self.assertEqual(
            (candidate["receipt_item_id"], candidate["purchase_journal_id"], candidate["line_total"],
             candidate["checkout_paid_price"], candidate["net_paid_price"]),
            (lines[551], None, 10, 10, 7),
        )
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (8, 1))
        history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
        self.assertEqual([r["paid_price"] for r in history], [8])
        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog").json()["refund_review_count"], 1)

    def test_receipt_refund_split_stays_unmatched_unless_a_line_provably_adds_up(self):
        day = date(2026, 1, 21)
        scenarios = [
            # Amounts do not add up: EUR 10 becomes 7 kept + 2 refunded.
            ({"firefly_transaction_id": 55}, {551: 55}, [(551, 55, 700, 20), (553, 55, 200, 90)]),
            # 7 + 3 adds up, but the kept split has no proven journal link.
            ({"firefly_transaction_id": 65}, {}, [(651, 65, 700, 20), (653, 65, 300, 90)]),
            # Voucher/card halves of one EUR 10 unit: the card half becomes 2 kept + 3 refunded.
            ({"firefly_voucher_transaction_id": 75, "firefly_transaction_id": 76, "payment_mode": "split_vouchers",
              "voucher_count": 1, "voucher_unit_value": 5},
             {751: 75, 761: 76}, [(751, 75, 500, 20), (761, 76, 200, 20), (763, 76, 300, 90)]),
            # 7 + 3 adds up, but the refunded split was linked as a purchase before it moved.
            ({"firefly_transaction_id": 85}, {851: 85}, [(851, 85, 700, 20), (853, 85, 300, 90)]),
            # 3 + 4 + 3 adds up, but the rebuilt layout puts the line in the card transaction alone
            # while one proven kept split sits in the voucher transaction.
            ({"firefly_voucher_transaction_id": 95, "firefly_transaction_id": 96, "payment_mode": "split_vouchers"},
             {951: 95, 961: 96}, [(951, 95, 300, 20), (961, 96, 400, 20), (963, 96, 300, 90)]),
            # Each EUR 3 split alone completes the line, so neither is proven to be its refund.
            ({"firefly_transaction_id": 105}, {1051: 105},
             [(1051, 105, 700, 20), (1053, 105, 300, 90), (1054, 105, 300, 90)]),
        ]
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for fields, links, splits in scenarios:
                receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10, **fields)
                session.add(receipt)
                session.flush()
                item = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=10,
                                   regular_price=10, line_total=10)
                session.add(item)
                session.flush()
                for jid, gid in links.items():
                    session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=item.id,
                                                   firefly_transaction_id=gid, expected_line_journals=len(links)))
                for jid, gid, cents, destination in splits:
                    session.add(FireflySyncedSplit(
                        transaction_journal_id=jid, firefly_transaction_id=gid, tx_date=day, amount_cents=cents,
                        description="Mele Rosse Bio", normalized_description="mele rosse bio",
                        firefly_source_account_id=1, firefly_expense_account_id=destination,
                    ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day, transaction_journal_id=853,
                firefly_transaction_id=85, source_type="firefly_sync", paid_price=3, regular_price=3,
                normalized_unit_price=3,
            ))
            session.commit()

        cases = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual([(c["kind"], c["journal_ids"], c["candidates"]) for c in cases], [
            ("unmatched_receipt", [553], []), ("unmatched_receipt", [653], []), ("unmatched_receipt", [763], []),
            ("unmatched_receipt", [853], []), ("unmatched_receipt", [963], []),
            ("unmatched_receipt", [1053], []), ("unmatched_receipt", [1054], []),
        ])
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (60, 6))

    def test_multi_unit_receipt_line_partial_refund_needs_every_pushed_journal_linked(self):
        day = date(2026, 1, 21)
        # EUR 10 for 2 units plus a EUR 6 line, paid EUR 15: the units are pushed as 4.69 + 4.69.
        scenarios = [
            # One unit is edited into 1.69 kept plus a new 3.00 refunded split.
            (55, {551: 2, 552: 2}, [(551, 469, 20), (552, 169, 20), (553, 300, 90)]),
            # The second unit's journal was never linked at push, so the untouched line could look
            # complete with an unrelated 4.69 refund.
            (65, {651: 2}, [(651, 469, 20), (652, 469, 20), (653, 469, 90)]),
        ]
        lines = {}
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for gid, links, splits in scenarios:
                receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=15, firefly_transaction_id=gid)
                session.add(receipt)
                session.flush()
                units = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, quantity=2, paid_price=5,
                                    regular_price=5, line_total=10)
                other = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=6,
                                    regular_price=6, line_total=6)
                session.add_all([units, other])
                session.flush()
                lines[gid] = units.id
                for jid, expected in links.items():
                    session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=units.id,
                                                   firefly_transaction_id=gid, expected_line_journals=expected))
                session.add(ReceiptItemJournal(transaction_journal_id=gid * 10 + 4, receipt_item_id=other.id,
                                               firefly_transaction_id=gid, expected_line_journals=1))
                for jid, cents, destination in [*splits, (gid * 10 + 4, 562, 20)]:
                    session.add(FireflySyncedSplit(
                        transaction_journal_id=jid, firefly_transaction_id=gid, tx_date=day, amount_cents=cents,
                        description="Mele Rosse Bio" if destination == 20 else "Rimborso",
                        normalized_description="mele rosse bio" if destination == 20 else "rimborso",
                        firefly_source_account_id=1, firefly_expense_account_id=destination,
                    ))
            session.commit()

        cases = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual([(c["kind"], c["journal_ids"]) for c in cases],
                         [("partial_refund", [553]), ("unmatched_receipt", [653])])
        candidate, = cases[0]["candidates"]
        # The net option subtracts the refund from the checkout unit price: 5 - 3 / 2.
        self.assertEqual(
            (candidate["receipt_item_id"], candidate["quantity"], candidate["checkout_paid_price"],
             candidate["net_paid_price"]),
            (lines[55], 2, 5, 3.5),
        )
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (22, 3))

    def seed_receipt_unit_return(self, quantity=2, *, total=None):
        day = date(2026, 1, 21)
        total = 5 * quantity if total is None else total
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=total,
                              basket_discount=5 * quantity - total, firefly_transaction_id=55)
            session.add_all([receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, quantity=quantity,
                               paid_price=5, regular_price=5, line_total=quantity * 5)
            session.add(line)
            session.flush()
            iid = line.id
            session.add(PriceRecord(receipt_item_id=iid, product_id=self.product_id, firefly_account_id=20,
                                    recorded_date=day, quantity=quantity, paid_price=5, regular_price=5,
                                    package_size=1, normalized_unit_price=5, source_type="receipt"))
            cents, extra = divmod(round(total * 100), quantity)
            for index in range(quantity):
                jid = 551 + index
                session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=iid,
                                               firefly_transaction_id=55, expected_line_journals=quantity))
                session.add(FireflySyncedSplit(transaction_journal_id=jid, firefly_transaction_id=55,
                                              tx_date=day, amount_cents=cents + (index < extra),
                                              description="Mele", normalized_description="mele",
                                              firefly_source_account_id=1, firefly_expense_account_id=90 if index == 0 else 20))
            session.commit()
        return iid

    def test_partial_return_confirms_one_of_two_then_becomes_full_or_reverts_to_purchase(self):
        iid = self.seed_receipt_unit_return()
        self.enterContext(patch("app.api.v1.prices.firefly_client.resolve_expense_account_names",
                                new=AsyncMock(return_value={20: "Store"})))
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        answer = f"{queue}/lines/{iid}/partial-return"
        payload = {"journal_ids": [551]}

        def assert_counted(spend, prices):
            stats = self.client.get("/api/v1/analytics/tags").json()
            self.assertEqual((stats["total_spend"], stats["total_purchases"]), (spend, len(prices)))
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            self.assertEqual([r["paid_price"] for r in history], prices)

        def snapshot():
            with Session(self.engine) as session:
                return [[row.model_dump() for row in session.exec(select(model).order_by(model.id))]
                        for model in (Receipt, ReceiptItem, PriceRecord)]

        stored = snapshot()
        case, = self.client.get(queue).json()["items"]
        self.assertEqual(case["kind"], "partial_return")
        self.assertEqual((case["receipt_item_id"], case["journal_ids"], case["returned_units"], case["total_units"],
                          case["amount"]), (iid, [551], 1, 2, 5))
        self.assertEqual([c["receipt_item_id"] for c in case["candidates"]], [iid])
        assert_counted(0, [])
        self.assertEqual(self.client.put(answer, json={"journal_ids": [552]}).status_code, 409)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [551, 999]}).status_code, 404)
        self.assertEqual(self.client.put(f"{queue}/lines/999/partial-return", json=payload).status_code, 404)
        for invalid in ([], [0], [551, 551]):
            self.assertEqual(self.client.put(answer, json={"journal_ids": invalid}).status_code, 422)
        self.assertEqual(self.client.put(answer, json={**payload, "basis": "net"}).status_code, 422)
        for _ in range(2):
            self.assertEqual(self.client.put(answer, json=payload).status_code, 204)
            self.assertEqual(self.client.get(queue).json()["items"], [])
            assert_counted(5, [5])

        destinations = [90, 20]

        def handler(req):
            self.assertEqual(req.method, "GET")
            group = self.group(55, *((jid, "transfer" if dest == 90 else "withdrawal", 1, dest)
                                     for jid, dest in zip((551, 552), destinations, strict=True)))
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(200, json={"data": group})
            return httpx2.Response(200, json={"data": [group], "meta": {"pagination": {
                "current_page": 1, "total_pages": 1, "total": 2}}})

        self.use_firefly_transport(handler)
        sync = "/api/v1/firefly-sync/transactions"
        for mode in ("full", "incremental"):
            if mode == "incremental":
                with Session(self.engine) as session:
                    state = session.get(FireflySyncState, 1)
                    state.last_full_sync_at = datetime.now(timezone.utc) - timedelta(hours=1)
                    state.last_incremental_sync_at = None
                    session.commit()
            response = self.client.post(sync, params={"mode": mode})
            self.assertEqual((response.status_code, response.json()["status"]), (200, "synced"))
            self.assertEqual(self.client.get(queue).json()["items"], [])
            self.assertEqual(self.client.put(answer, json=payload).status_code, 204)
            assert_counted(5, [5])
        # While the answer is active, a competing set or an unknown journal changes nothing.
        for competing in ([552], [551, 552]):
            self.assertEqual(self.client.put(answer, json={"journal_ids": competing}).status_code, 409, competing)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [551, 999]}).status_code, 404)
        with Session(self.engine) as session:
            self.assertEqual([d.transaction_journal_id for d in session.exec(select(PartialRefundDecision))], [551])
        assert_counted(5, [5])
        destinations[1] = 90
        self.assertEqual(self.client.post(sync, params={"mode": "full"}).json()["status"], "synced")
        self.assertEqual(self.client.get(queue).json()["items"], [])
        self.assertEqual(self.client.put(answer, json=payload).status_code, 409)
        assert_counted(0, [])
        destinations[:] = [20, 20]
        self.assertEqual(self.client.post(sync, params={"mode": "full"}).json()["status"], "synced")
        self.assertEqual(self.client.get(queue).json()["items"], [])
        assert_counted(10, [5])
        self.assertEqual(snapshot(), stored)

    def test_partial_return_requires_reconfirmation_of_an_enlarged_set_and_deducts_units_at_line_price(self):
        # 3 units at EUR 5 with a EUR 1 basket coupon: pushed as 4.67 + 4.67 + 4.66, counted at the line's 15.
        iid = self.seed_receipt_unit_return(3, total=14)
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        answer = f"{queue}/lines/{iid}/partial-return"
        case, = self.client.get(queue).json()["items"]
        self.assertEqual(case["amount"], 4.67)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [551]}).status_code, 204)
        self.assertEqual(self.client.get("/api/v1/analytics/tags").json()["total_spend"], 10)
        with Session(self.engine) as session:
            first_answer = session.get(PartialRefundDecision, 551).model_dump()
            third = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 553)).one()
            third.firefly_expense_account_id = 90
            session.commit()
        case, = self.client.get(queue).json()["items"]
        self.assertEqual((case["returned_units"], case["total_units"], case["journal_ids"]), (2, 3, [551, 553]))
        self.assertEqual(self.client.get("/api/v1/analytics/tags").json()["total_spend"], 0)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [551]}).status_code, 409)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [553]}).status_code, 409)
        self.assertEqual(self.client.put(answer, json={"journal_ids": [553, 551]}).status_code, 204)
        self.assertEqual(self.client.get(queue).json()["items"], [])
        self.assertEqual(self.client.get("/api/v1/analytics/tags").json()["total_spend"], 5)
        with Session(self.engine) as session:
            self.assertEqual(session.get(PartialRefundDecision, 551).model_dump(), first_answer)

    def test_partial_return_revalidates_push_evidence_and_destinations_before_saving(self):
        iid = self.seed_receipt_unit_return()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        answer = f"{queue}/lines/{iid}/partial-return"
        payload = {"journal_ids": [551]}
        with Session(self.engine) as session:
            session.get(Product, self.product_id).sale_mode = "loose_weight"
            session.add(RefundAccountMapping(liability_account_id=91, store_account_id=21))
            session.commit()
        self.assertEqual(self.client.get(queue).json()["items"][0]["kind"], "partial_return")
        # Each edit invalidates the previously displayed choice. In particular a lookalike
        # journal must not stand in for the missing original, even for the same amount.
        with Session(self.engine) as session:
            kept, returned = [session.exec(select(FireflySyncedSplit).where(
                FireflySyncedSplit.transaction_journal_id == jid)).one() for jid in (552, 551)]
            link = session.get(ReceiptItemJournal, 552)
            for row, field, changed in (
                (kept, "transaction_journal_id", 555),
                (link, "expected_line_journals", None),
                (link, "expected_line_journals", 3),
                (returned, "firefly_expense_account_id", 91),
                (kept, "firefly_expense_account_id", 21),
                (kept, "firefly_source_account_id", 90),
                (kept, "amount_cents", 300),
            ):
                with self.subTest(field=field, changed=changed):
                    original = getattr(row, field)
                    setattr(row, field, changed)
                    session.commit()
                    try:
                        case, = self.client.get(queue).json()["items"]
                        self.assertEqual(case["kind"], "partial_receipt")
                        self.assertEqual(self.client.put(answer, json=payload).status_code, 409)
                    finally:
                        setattr(row, field, original)
                        session.commit()
            self.assertEqual(session.exec(select(PartialRefundDecision)).all(), [])

    def test_partial_return_accepts_whole_units_across_payment_legs_but_not_loose_weight_halves(self):
        iid = self.seed_receipt_unit_return()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        with Session(self.engine) as session:
            line = session.get(ReceiptItem, iid)
            receipt = line.receipt
            receipt.payment_mode = "split_vouchers"
            receipt.voucher_count = 1
            receipt.voucher_unit_value = 5
            receipt.firefly_voucher_transaction_id = 54
            voucher = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            voucher.firefly_transaction_id = 54
            voucher.firefly_source_account_id = 2
            session.get(ReceiptItemJournal, 551).firefly_transaction_id = 54
            session.commit()
            # Two packaged units at 5 each: voucher pays for one entire unit.
            self.assertEqual(self.client.get(queue).json()["items"][0]["kind"], "partial_return")
            # The same two journals for 2 kg sold by weight are halves of one payment, not units.
            line.sale_mode = "loose_weight"
            session.commit()
        case, = self.client.get(queue).json()["items"]
        self.assertEqual(case["kind"], "partial_receipt")
        self.assertEqual(self.client.put(f"{queue}/lines/{iid}/partial-return", json={"journal_ids": [551]}).status_code, 409)

    def test_partial_return_keeps_one_legacy_price_after_confirmation(self):
        iid = self.seed_receipt_unit_return()
        self.enterContext(patch("app.api.v1.prices.firefly_client.resolve_expense_account_names",
                                new=AsyncMock(return_value={20: "Store"})))
        with Session(self.engine) as session:
            price = session.exec(select(PriceRecord)).one()
            price.receipt_item_id = None
            price_id = price.id
            session.add(PriceRecord(product_id=self.product_id, firefly_account_id=20, recorded_date=price.recorded_date,
                                    transaction_journal_id=552, firefly_transaction_id=55, quantity=1, paid_price=5,
                                    regular_price=5, source_type="firefly_sync"))
            session.commit()
        history = f"/api/v1/prices/history/{self.product_id}"
        self.assertEqual(self.client.get(history).json()["records"], [])
        answer = f"/api/v1/firefly-sync/backlog/refund-reviews/lines/{iid}/partial-return"
        self.assertEqual(self.client.put(answer, json={"journal_ids": [551]}).status_code, 204)
        self.assertEqual([r["id"] for r in self.client.get(history).json()["records"]], [price_id])

    def seed_receipt_partial_refund(self, *, quantity=1, discount=False):
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=18, firefly_transaction_id=55)
            session.add_all([receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            lines, prices = [], []
            for jid, total, qty in [(551, 10, quantity), (552, 8, 1)]:
                paid = total / qty
                regular = 12 / qty if discount and jid == 551 else paid
                item = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, quantity=qty, paid_price=paid,
                                   regular_price=regular, line_total=total, is_discount=regular > paid,
                                   sale_mode="loose_weight" if qty != 1 else "packaged")
                session.add(item)
                session.flush()
                lines.append(item.id)
                price = PriceRecord(receipt_item_id=item.id, product_id=self.product_id, firefly_account_id=20,
                                    recorded_date=day, paid_price=paid, regular_price=regular, quantity=qty,
                                    is_discount=item.is_discount, unit="pcs", package_size=1,
                                    normalized_unit_price=paid, normalized_regular_price=regular, source_type="receipt")
                session.add(price)
                session.flush()
                prices.append(price.id)
                session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=item.id,
                                               firefly_transaction_id=55, expected_line_journals=1))
            for jid, cents, dest in [(551, 700, 20), (552, 800, 20), (553, 300, 90)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=cents,
                    description="Mele Rosse Bio", normalized_description="mele rosse bio",
                    firefly_source_account_id=1, firefly_expense_account_id=dest,
                ))
            session.commit()
        return lines, prices

    def assert_receipt_partial_refund_lifecycle(self, basis, expected, *, discount=False):
        lines, prices = self.seed_receipt_partial_refund(discount=discount)
        self.enterContext(patch("app.api.v1.prices.firefly_client.resolve_expense_account_names",
                                new=AsyncMock(return_value={20: "Store"})))
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        answer = queue + "/553/partial-refund"
        payload = {"receipt_item_id": lines[0], "basis": basis}

        def snapshot():
            with Session(self.engine) as session:
                return [[row.model_dump() for row in session.exec(select(model).order_by(model.id))]
                        for model in (Receipt, ReceiptItem, PriceRecord)]

        stored = snapshot()
        for invalid in ({"receipt_item_id": 0, "basis": basis},
                        {"receipt_item_id": lines[0], "basis": basis, "none_of_these": True},
                        {"receipt_item_id": lines[0], "purchase_journal_id": 551, "basis": basis}):
            self.assertEqual(self.client.put(answer, json=invalid).status_code, 422, invalid)
        for stale in ({"receipt_item_id": lines[1], "basis": basis},
                      {"purchase_journal_id": 551, "basis": basis}, {"none_of_these": True}):
            self.assertEqual(self.client.put(answer, json=stale).status_code, 409, stale)
        self.assertEqual(self.client.put(queue + "/999/partial-refund", json=payload).status_code, 404)
        for _ in range(2):
            response = self.client.put(answer, json=payload)
            self.assertEqual(response.status_code, 204, response.text)
        for competing in ({"receipt_item_id": lines[1], "basis": basis},
                          {"receipt_item_id": lines[0], "basis": "net" if basis == "checkout" else "checkout"},
                          {"purchase_journal_id": lines[0], "basis": basis}, {"none_of_these": True}):
            self.assertEqual(self.client.put(answer, json=competing).status_code, 409, competing)

        def assert_kept(price, spend):
            self.assertEqual(self.client.get(queue).json()["items"], [])
            stats = self.client.get("/api/v1/analytics/tags").json()
            self.assertEqual((stats["total_spend"], stats["total_purchases"]), (spend, 2))
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()
            records = {r["id"]: r for r in history["records"]}
            regular = 12 if discount else price
            self.assertEqual(tuple(records[prices[0]][key] for key in
                                   ("paid_price", "regular_price", "normalized_unit_price", "normalized_regular_price")),
                             (price, regular, price, regular))
            self.assertEqual(records[prices[1]]["paid_price"], 8)
            self.assertEqual(history["analysis"]["all_time_low"], min(price, 8))
            item = next(i for i in stats["items"] if i["product_id"] == self.product_id)
            self.assertEqual((item["min_unit_price"], item["median_unit_price"]), (min(price, 8), (price + 8) / 2))
            self.assertEqual(snapshot(), stored)

        destination = 90
        def handler(req):
            self.assertEqual(req.method, "GET")
            group = self.group(55, (551, "withdrawal", 1, 20), (552, "withdrawal", 1, 20),
                               (553, "transfer", 1, destination))
            for split, amount in zip(group["attributes"]["transactions"], ("7", "8", "3"), strict=True):
                split.update(description="Mele Rosse Bio", date="2026-01-21", amount=amount)
            if req.url.path == "/api/v1/transactions/55":
                return httpx2.Response(200, json={"data": group})
            return httpx2.Response(200, json={"data": [group], "meta": {"pagination": {
                "current_page": 1, "total_pages": 1, "total": 3}}})
        self.use_firefly_transport(handler)
        assert_kept(expected, 15)
        for mode in ("full", "incremental"):
            if mode == "incremental":
                with Session(self.engine) as session:
                    state = session.get(FireflySyncState, 1)
                    state.last_full_sync_at = datetime.now(timezone.utc) - timedelta(hours=1)
                    state.last_incremental_sync_at = None
                    session.commit()
            response = self.client.post(f"/api/v1/firefly-sync/transactions?mode={mode}")
            self.assertEqual((response.status_code, response.json()["status"]), (200, "synced"))
            assert_kept(expected, 15)
            self.assertEqual(self.client.put(answer, json=payload).status_code, 204)
        destination = 20
        self.assertEqual(self.client.post("/api/v1/firefly-sync/transactions?mode=full").status_code, 200)
        assert_kept(10, 18)
        self.assertEqual(self.client.put(answer, json=payload).status_code, 409)
        with Session(self.engine) as session:
            saved = session.get(PartialRefundDecision, 553)
            self.assertEqual((saved.receipt_item_id, saved.purchase_journal_id, saved.basis), (lines[0], None, basis))

    def test_receipt_partial_refund_checkout_is_persistent_and_reversible(self):
        self.assert_receipt_partial_refund_lifecycle("checkout", 10)

    def test_receipt_partial_refund_net_is_persistent_and_keeps_regular_discount_price(self):
        self.assert_receipt_partial_refund_lifecycle("net", 7, discount=True)

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_receipt_sequential_checkout_then_net_refunds_count_only_the_kept_amount(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        lines, prices = self.seed_receipt_partial_refund()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        response = self.client.put(queue + "/553/partial-refund",
                                   json={"receipt_item_id": lines[0], "basis": "checkout"})
        self.assertEqual(response.status_code, 204, response.text)
        with Session(self.engine) as session:
            kept = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            kept.amount_cents = 600
            session.add(FireflySyncedSplit(
                transaction_journal_id=554, firefly_transaction_id=55, tx_date=kept.tx_date, amount_cents=100,
                description="Refund", normalized_description="refund", firefly_source_account_id=1,
                firefly_expense_account_id=90,
            ))
            session.commit()
        case, = self.client.get(queue).json()["items"]
        self.assertEqual(case["kind"], "partial_refund")
        candidate, = case["candidates"]
        self.assertEqual((case["journal_ids"], candidate["receipt_item_id"],
                          candidate["checkout_paid_price"], candidate["net_paid_price"]), ([554], lines[0], 10, 9))
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (8, 1))
        self.assertEqual([r["id"] for r in self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]],
                         [prices[1]])
        self.assertEqual(self.client.put(queue + "/553/partial-refund",
                                         json={"receipt_item_id": lines[0], "basis": "checkout"}).status_code, 204)
        self.assertEqual(self.client.put(queue + "/554/partial-refund",
                                         json={"receipt_item_id": lines[0], "basis": "net"}).status_code, 204)
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (14, 2))
        history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
        self.assertEqual([r["paid_price"] for r in history], [9, 8])
        self.assertEqual(self.client.get(queue).json()["items"], [])

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_receipt_net_then_checkout_hints_and_price_edit_keep_the_stored_unit_price(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        lines, prices = self.seed_receipt_partial_refund(quantity=2)
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        self.assertEqual(self.client.put(queue + "/553/partial-refund",
                                         json={"receipt_item_id": lines[0], "basis": "net"}).status_code, 204)
        with Session(self.engine) as session:
            kept = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            kept.amount_cents = 600
            session.add(FireflySyncedSplit(
                transaction_journal_id=554, firefly_transaction_id=55, tx_date=kept.tx_date, amount_cents=100,
                description="Refund", normalized_description="refund", firefly_source_account_id=1,
                firefly_expense_account_id=90,
            ))
            session.commit()
        case, = self.client.get(queue).json()["items"]
        candidate, = case["candidates"]
        self.assertEqual((candidate["quantity"], candidate["checkout_paid_price"], candidate["net_paid_price"]), (2, 3.5, 3))
        self.assertEqual(self.client.put(queue + "/554/partial-refund",
                                         json={"receipt_item_id": lines[0], "basis": "checkout"}).status_code, 204)
        record = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"][0]
        self.assertEqual((record["paid_price"], record["regular_price"], record["normalized_unit_price"]), (3.5, 3.5, 3.5))
        # Price History sends only metadata, never its displayed refund-adjusted paid price.
        response = self.client.patch(f"/api/v1/prices/{prices[0]}", json={
            "quantity": 3, "unit": "pcs", "is_discount": False, "confirm_verified": True,
        })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((response.json()["paid_price"], response.json()["regular_price"]), (5, 5))
        record = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"][0]
        self.assertEqual((record["paid_price"], record["regular_price"]), (3.5, 3.5))
        self.assertEqual(record["receipt_line_total"], 7)
        self.assertEqual(record["normalized_unit_price"], 2.333)
        with Session(self.engine) as session:
            line = session.get(ReceiptItem, lines[0])
            self.assertEqual((line.quantity, line.paid_price, line.line_total), (2, 5, 10))
            self.assertEqual(session.get(PriceRecord, prices[0]).paid_price, 5)

    def test_receipt_partial_refund_rejects_a_candidate_changed_since_the_review(self):
        lines, _ = self.seed_receipt_partial_refund()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        self.assertEqual(self.client.get(queue).json()["items"][0]["candidates"][0]["receipt_item_id"], lines[0])
        with Session(self.engine) as session:
            kept = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            kept.amount_cents = 800
            session.commit()
        response = self.client.put(queue + "/553/partial-refund", json={"receipt_item_id": lines[0], "basis": "net"})
        self.assertEqual(response.status_code, 409, response.text)
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(PartialRefundDecision)).all(), [])

    def test_receipt_saved_refund_stops_applying_when_its_purchase_leaves_the_store(self):
        lines, _ = self.seed_receipt_partial_refund()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        payload = {"receipt_item_id": lines[0], "basis": "net"}
        self.assertEqual(self.client.put(queue + "/553/partial-refund", json=payload).status_code, 204)
        with Session(self.engine) as session:
            kept = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            kept.firefly_expense_account_id = 90
            session.commit()
        self.assertEqual(self.client.put(queue + "/553/partial-refund", json=payload).status_code, 409)
        # The whole line is now a V1 full return; the answered refund raises no new case.
        self.assertEqual(self.client.get(queue).json()["items"], [])
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (8, 1))

        def queue_after(jid, account):
            with Session(self.engine) as session:
                split = session.exec(select(FireflySyncedSplit).where(
                    FireflySyncedSplit.transaction_journal_id == jid)).one()
                if account is None:
                    session.delete(split)
                else:
                    split.firefly_expense_account_id = account
                session.commit()
            return [(c["kind"], c["journal_ids"]) for c in self.client.get(queue).json()["items"]]

        with Session(self.engine) as session:
            self.assertIsNotNone(session.get(PartialRefundDecision, 553))
            session.add(RefundAccountMapping(liability_account_id=91, store_account_id=21))
            session.commit()
        # Another store's refund, or a deleted purchase journal (#64), leaves the refund unexplained as in V1.
        self.assertEqual(queue_after(553, 91), [("unmatched_receipt", [553])])
        self.assertEqual(queue_after(553, 90), [])
        self.assertEqual(queue_after(551, None), [("unmatched_receipt", [553])])

    def test_receipt_later_refund_counts_a_previously_confirmed_split_moved_back_to_the_store(self):
        lines, _ = self.seed_receipt_partial_refund()
        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        payload = {"receipt_item_id": lines[0], "basis": "net"}
        self.assertEqual(self.client.put(queue + "/553/partial-refund", json=payload).status_code, 204)
        with Session(self.engine) as session:
            kept = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 551)).one()
            kept.amount_cents = 600
            moved_back = session.exec(select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 553)).one()
            moved_back.firefly_expense_account_id = 20
            session.add(FireflySyncedSplit(
                transaction_journal_id=554, firefly_transaction_id=55, tx_date=kept.tx_date, amount_cents=100,
                description="Refund", normalized_description="refund", firefly_source_account_id=1,
                firefly_expense_account_id=90,
            ))
            session.commit()
        case, = self.client.get(queue).json()["items"]
        self.assertEqual(case["kind"], "partial_refund")
        candidate, = case["candidates"]
        self.assertEqual((candidate["receipt_item_id"], candidate["checkout_paid_price"], candidate["net_paid_price"]),
                         (lines[0], 10, 9))
        self.assertEqual(self.client.put(queue + "/553/partial-refund", json=payload).status_code, 409)
        self.assertEqual(self.client.put(queue + "/554/partial-refund", json=payload).status_code, 204)
        stats = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats["total_spend"], stats["total_purchases"]), (17, 2))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_only_the_confirmed_liability_id_excludes_purchases_whatever_its_name(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            for jid, euros, destination, name in [
                (551, 8, 20, "Store"), (552, 5, 90, "Refunds Store"), (553, 6, 91, "Refunds Store"),
            ]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=55, tx_date=day, amount_cents=euros * 100,
                    description="Item", normalized_description="item", firefly_source_account_id=1,
                    firefly_expense_account_id=destination, firefly_expense_account_name=name,
                    linked_product_id=self.product_id,
                ))
                session.add(PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                    transaction_journal_id=jid, firefly_transaction_id=55, source_type="firefly_sync",
                    paid_price=euros, regular_price=euros, normalized_unit_price=euros,
                ))
            session.commit()

        def kept():
            stats = self.client.get("/api/v1/analytics/tags").json()
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            return stats["total_spend"], stats["total_purchases"], sorted(r["paid_price"] for r in history)

        self.assertEqual(kept(), (19, 3, [5, 6, 8]))
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        self.assertEqual(kept(), (14, 2, [6, 8]))
        with Session(self.engine) as session:
            for row in session.exec(select(FireflySyncedSplit).where(col(FireflySyncedSplit.transaction_journal_id).in_([552, 553]))):
                row.firefly_expense_account_name = "Renamed"
            session.commit()
        self.assertEqual(kept(), (14, 2, [6, 8]))
        self.assertEqual(self.client.delete("/api/v1/accounts/refund-mappings/90").status_code, 204)
        self.assertEqual(kept(), (19, 3, [5, 6, 8]))

    def test_mirroring_stages_whole_receipt_deletion_and_can_roll_back(self):
        day = date(2024, 1, 1)

        def stored(session):
            return (
                {r.id: r.model_dump() for r in session.exec(select(Receipt))},
                {i.id: i.model_dump() for i in session.exec(select(ReceiptItem))},
                {p.id: p.model_dump() for p in session.exec(select(PriceRecord))},
                {l.transaction_journal_id: l.model_dump() for l in session.exec(select(ReceiptItemJournal))},
            )

        with Session(self.engine) as session:
            gone = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10, firefly_transaction_id=900)
            draft = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5)
            complete = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=901)
            session.add_all([gone, draft, complete])
            session.flush()
            for receipt, count in [(gone, 2), (draft, 1), (complete, 1)]:
                for index in range(count):
                    line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id,
                                       paid_price=5, regular_price=5, line_total=5)
                    session.add(line)
                    session.flush()
                    session.add(PriceRecord(
                        receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20,
                        recorded_date=day, source_type="receipt", paid_price=5, regular_price=5,
                    ))
                    if receipt.firefly_transaction_id is not None:
                        session.add(ReceiptItemJournal(
                            transaction_journal_id=receipt.firefly_transaction_id * 10 + index,
                            receipt_item_id=line.id, firefly_transaction_id=receipt.firefly_transaction_id,
                        ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                source_type="manual", firefly_transaction_id=900, paid_price=5, regular_price=5,
            ))
            session.commit()
            loaded = session.exec(select(Receipt).options(selectinload(Receipt.items))).all()
            self.assertEqual({r.id: len(r.items) for r in loaded}, {gone.id: 2, draft.id: 1, complete.id: 1})
            initial = stored(session)
            gone_lines = {iid for iid, row in initial[1].items() if row["receipt_id"] == gone.id}
            expected = (
                {rid: row for rid, row in initial[0].items() if rid != gone.id},
                {iid: row for iid, row in initial[1].items() if iid not in gone_lines},
                {pid: row for pid, row in initial[2].items() if row["receipt_item_id"] not in gone_lines},
                {jid: row for jid, row in initial[3].items() if row["receipt_item_id"] not in gone_lines},
            )
            deleted = firefly_deletions.FireflyDeletions(groups={900})
            with self.assertLogs("app.services.firefly_deletions", "INFO") as logs:
                firefly_deletions.mirror_firefly_deletions(session, deleted)
            self.assertEqual(stored(session), expected)
            self.assertEqual(logs.output, [
                f"INFO:app.services.firefly_deletions:Staging receipt deletion: receipt_id={gone.id} "
                "store_account_id=20 purchase_date=2024-01-01 lines_removed=2 "
                "total_before=10.00 total_after=0.00"
            ])
            session.rollback()
            self.assertEqual(stored(session), initial)
            firefly_deletions.mirror_firefly_deletions(session, deleted)
            session.commit()

        with Session(self.engine) as session:
            self.assertEqual(stored(session), expected)
            firefly_deletions.mirror_firefly_deletions(session, deleted)
            session.commit()
            self.assertEqual(stored(session), expected)

    def test_mirroring_requires_all_non_null_receipt_groups_to_be_deleted(self):
        with Session(self.engine) as session:
            split = Receipt(firefly_account_id=20, total_amount=5, payment_mode="split_vouchers",
                            firefly_transaction_id=902, firefly_voucher_transaction_id=903,
                            source_account_id=1, voucher_account_id=2, voucher_count=1)
            voucher_only = Receipt(firefly_account_id=20, total_amount=5, payment_mode="split_vouchers",
                                   firefly_voucher_transaction_id=904, voucher_account_id=2, voucher_count=1)
            session.add_all([split, voucher_only])
            session.flush()
            for receipt in (split, voucher_only):
                line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=5, line_total=5)
                session.add(line)
                session.flush()
                session.add(PriceRecord(receipt_item_id=line.id, product_id=self.product_id,
                                        firefly_account_id=20, paid_price=5, regular_price=5))
                if receipt is split:
                    session.add(ReceiptItemJournal(transaction_journal_id=902, receipt_item_id=line.id,
                                                   firefly_transaction_id=902))
                    session.add(FireflySyncedSplit(
                        transaction_journal_id=902, firefly_transaction_id=902, tx_date=receipt.purchase_date,
                        amount_cents=500, description="Item 902", normalized_description="item 902",
                        firefly_expense_account_id=20,
                    ))
            session.commit()
            initial = {r.id: r.model_dump() for r in session.exec(select(Receipt))}
            initial_items = {i.id: i.model_dump() for i in session.exec(select(ReceiptItem))}
            initial_prices = {p.id: p.model_dump() for p in session.exec(select(PriceRecord))}
            for deleted in (
                firefly_deletions.FireflyDeletions(),
                firefly_deletions.FireflyDeletions(journals={902, 903, 904}),
                firefly_deletions.FireflyDeletions(groups={902}),
                firefly_deletions.FireflyDeletions(groups={903}),
            ):
                firefly_deletions.mirror_firefly_deletions(session, deleted)
                session.commit()
                self.assertEqual({r.id: r.model_dump() for r in session.exec(select(Receipt))}, initial)
                self.assertEqual({i.id: i.model_dump() for i in session.exec(select(ReceiptItem))}, initial_items)
                self.assertEqual({p.id: p.model_dump() for p in session.exec(select(PriceRecord))}, initial_prices)
            self.assertIsNone(session.get(FireflySyncedSplit, 902))
            self.assertIsNone(session.get(ReceiptItemJournal, 902))

            firefly_deletions.mirror_firefly_deletions(
                session, firefly_deletions.FireflyDeletions(groups={902, 903, 904}),
            )
            session.commit()
            self.assertEqual(session.exec(select(Receipt)).all(), [])
            self.assertEqual(session.exec(select(ReceiptItem)).all(), [])
            self.assertEqual(session.exec(select(PriceRecord)).all(), [])

    def attachment_storage(self, files: dict[str, bytes]) -> Path:
        root = Path(self.enterContext(tempfile.TemporaryDirectory())) / "receipts"
        self.enterContext(patch.object(settings, "STORAGE_DIR", str(root)))
        for stored_path, data in files.items():
            (root / stored_path).parent.mkdir(parents=True, exist_ok=True)
            (root / stored_path).write_bytes(data)
        return root

    @staticmethod
    def attachment(receipt_id: int, stored_path: str) -> ReceiptAttachment:
        return ReceiptAttachment(receipt_id=receipt_id, filename="photo.jpg", stored_path=stored_path,
                                 file_type="image/jpeg", file_size_bytes=1, sha256_hash="unused")

    def test_mirroring_removes_attachments_and_only_unreferenced_files_after_commit(self):
        files = {"aa/own.jpg": b"own", "bb/shared.jpg": b"shared", "../outside.jpg": b"outside"}
        root = self.attachment_storage(files)
        gone_paths = {"aa/own.jpg", "bb/shared.jpg", "cc/missing.jpg", "../outside.jpg"}
        with Session(self.engine) as session:
            gone = Receipt(firefly_account_id=20, total_amount=5, firefly_transaction_id=900)
            kept = Receipt(firefly_account_id=20, total_amount=5)
            session.add_all([gone, kept])
            session.flush()
            session.add_all([self.attachment(gone.id, path) for path in sorted(gone_paths)])
            shared = self.attachment(kept.id, "bb/shared.jpg")
            session.add(shared)
            session.commit()
            kept_id, shared_id = kept.id, shared.id
            self.assertEqual(len(gone.attachments), 4)
            deleted = firefly_deletions.FireflyDeletions(groups={900})

            self.assertEqual(firefly_deletions.mirror_firefly_deletions(session, deleted), gone_paths)
            with self.assertRaises(RuntimeError):
                firefly_deletions.remove_unreferenced_attachment_files(session, gone_paths)
            session.rollback()
            self.assertEqual(len(session.exec(select(ReceiptAttachment)).all()), 5)
            self.assertEqual({path: (root / path).read_bytes() for path in files}, files)

            self.assertEqual(firefly_deletions.mirror_firefly_deletions(session, deleted), gone_paths)
            session.commit()
            with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                firefly_deletions.remove_unreferenced_attachment_files(session, gone_paths)

        self.assertEqual(logs.output, [
            "WARNING:app.services.firefly_deletions:Skipping attachment path outside storage: ../outside.jpg",
        ])
        self.assertFalse((root / "aa/own.jpg").exists())
        self.assertEqual((root / "../outside.jpg").read_bytes(), b"outside")
        with Session(self.engine) as session:
            self.assertEqual([(a.id, a.receipt_id) for a in session.exec(select(ReceiptAttachment))],
                             [(shared_id, kept_id)])
        response = self.client.get(f"/api/v1/receipts/{kept_id}/attachments/{shared_id}")
        self.assertEqual((response.status_code, response.content), (200, b"shared"))

    def test_attachment_file_cleanup_logs_unlink_errors_and_keeps_the_commit(self):
        root = self.attachment_storage({"aa/own.jpg": b"own"})
        with Session(self.engine) as session:
            gone = Receipt(firefly_account_id=20, total_amount=5, firefly_transaction_id=900)
            session.add(gone)
            session.flush()
            session.add(self.attachment(gone.id, "aa/own.jpg"))
            session.commit()
            paths = firefly_deletions.mirror_firefly_deletions(
                session, firefly_deletions.FireflyDeletions(groups={900}),
            )
            session.commit()
            with (
                patch.object(Path, "unlink", autospec=True, side_effect=PermissionError("read-only")),
                self.assertLogs("app.services.firefly_deletions", "WARNING") as logs,
            ):
                firefly_deletions.remove_unreferenced_attachment_files(session, paths)

        self.assertEqual(logs.output, [
            "WARNING:app.services.firefly_deletions:Could not remove attachment file aa/own.jpg: read-only",
        ])
        self.assertEqual((root / "aa/own.jpg").read_bytes(), b"own")
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(Receipt)).all(), [])
            self.assertEqual(session.exec(select(ReceiptAttachment)).all(), [])

    def test_attachment_cleanup_keeps_files_when_write_lock_setup_fails(self):
        root = self.attachment_storage({"aa/own.jpg": b"own"})
        with Session(self.engine) as session:
            gone = Receipt(firefly_account_id=20, total_amount=5, firefly_transaction_id=900)
            session.add(gone)
            session.flush()
            session.add(self.attachment(gone.id, "aa/own.jpg"))
            session.commit()
            paths = firefly_deletions.mirror_firefly_deletions(
                session, firefly_deletions.FireflyDeletions(groups={900}),
            )
            session.commit()

            def fail_write_lock(conn, cursor, statement, parameters, context, executemany):
                if statement == "BEGIN IMMEDIATE":
                    raise SQLAlchemyError("database unavailable")

            event.listen(self.engine, "before_cursor_execute", fail_write_lock)
            try:
                with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                    firefly_deletions.remove_unreferenced_attachment_files(session, paths)
            finally:
                event.remove(self.engine, "before_cursor_execute", fail_write_lock)

        self.assertEqual(logs.output, [
            "WARNING:app.services.firefly_deletions:Attachment cleanup database operation failed; "
            "keeping attachment files ['aa/own.jpg']: database unavailable",
        ])
        self.assertEqual((root / "aa/own.jpg").read_bytes(), b"own")
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(Receipt)).all(), [])
            self.assertEqual(session.exec(select(ReceiptAttachment)).all(), [])

    def test_mirroring_removes_retired_pushes_and_their_cached_copies(self):
        self.enterContext(patch("app.services.firefly_backlog.firefly_client.resolve_expense_account_names",
                                new_callable=AsyncMock, return_value={20: "Store"}))
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            # R was force re-pushed from group 400 to 401; K's retired group 410 must stay hidden.
            repushed = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=401)
            kept = Receipt(firefly_account_id=20, purchase_date=day, total_amount=0)
            session.add_all([repushed, kept])
            session.flush()
            line = ReceiptItem(receipt_id=repushed.id, product_id=self.product_id,
                               paid_price=5, regular_price=5, line_total=5)
            session.add(line)
            session.flush()
            session.add(PriceRecord(
                receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                source_type="receipt", paid_price=5, regular_price=5, normalized_unit_price=5,
            ))
            session.add_all([
                RetiredReceiptPush(firefly_transaction_id=400, receipt_id=repushed.id),
                RetiredReceiptPush(firefly_transaction_id=410, receipt_id=kept.id),
            ])
            for jid in (4001, 4011):
                session.add(ReceiptItemJournal(transaction_journal_id=jid, receipt_item_id=line.id,
                                               firefly_transaction_id=jid // 10))
            for jid, linked in [(4001, True), (4002, False), (4101, False), (5001, False)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_type="withdrawal",
                    tx_date=day, amount_cents=500, description="Item", normalized_description="item",
                    firefly_category_name="Groceries", firefly_source_account_id=1, firefly_expense_account_id=20,
                    linked_product_id=self.product_id if linked else None,
                ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day, transaction_journal_id=4001,
                firefly_transaction_id=400, source_type="firefly_sync", paid_price=5, regular_price=5,
                normalized_unit_price=5,
            ))
            session.commit()
            kept_id = kept.id

        def surfaces():
            stats = self.client.get("/api/v1/analytics/tags").json()
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
            backlog = {
                status: sorted(j for g in self.client.get("/api/v1/firefly-sync/backlog",
                                                          params={"status": status}).json()["groups"]
                               for j in g["journal_ids"])
                for status in ("unassociated", "linked")
            }
            return (stats["total_spend"], stats["total_purchases"]), [r["source_type"] for r in history], backlog

        hidden = {"unassociated": [5001], "linked": []}
        self.assertEqual(surfaces(), ((5, 1), ["receipt"], hidden))
        with Session(self.engine) as session:
            firefly_deletions.mirror_firefly_deletions(session, firefly_deletions.FireflyDeletions(groups={401}))
            session.commit()

        self.assertEqual(surfaces(), ((0, 0), [], hidden))
        with Session(self.engine) as session:
            self.assertEqual([r.id for r in session.exec(select(Receipt))], [kept_id])
            self.assertEqual([(r.firefly_transaction_id, r.receipt_id) for r in session.exec(select(RetiredReceiptPush))],
                             [(410, kept_id)])
            self.assertEqual(session.exec(select(FireflySyncedSplit.transaction_journal_id)
                                          .order_by(FireflySyncedSplit.transaction_journal_id)).all(), [4101, 5001])
            self.assertEqual(session.exec(select(PriceRecord)).all(), [])
            self.assertEqual(session.exec(select(ReceiptItemJournal)).all(), [])

    def legacy_item(self, receipt: Receipt, paid: float = 5) -> ReceiptItem:
        return ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=paid,
                           regular_price=paid, line_total=paid)

    def legacy_price(self, receipt: Receipt, paid: float = 5, **fields) -> PriceRecord:
        """A pre-0016 receipt price: same pricing as `legacy_item`, no `receipt_item_id`."""
        return PriceRecord(**{
            "product_id": self.product_id, "firefly_account_id": receipt.firefly_account_id,
            "recorded_date": receipt.purchase_date, "notes": receipt.notes, "source_type": "receipt",
            "paid_price": paid, "regular_price": paid, "quantity": 1, "package_size": 1,
            "normalized_unit_price": paid, **fields,
        })

    @staticmethod
    def kept_legacy_price_logs(price_ids: list[int], removed: int, lines: int) -> list[str]:
        return [
            f"WARNING:app.services.firefly_deletions:Keeping legacy price {pid}: cohort prices {price_ids} "
            f"cannot be matched to the removed lines ({removed} of {lines} unpriced lines removed)"
            for pid in price_ids
        ]

    def stored_ids(self, session: Session, model) -> list[int]:
        return session.exec(select(model.id).order_by(model.id)).all()

    def test_mirroring_removes_a_legacy_receipts_unlinked_prices(self):
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            legacy = Receipt(firefly_account_id=20, purchase_date=day, total_amount=18, firefly_transaction_id=900)
            # A linked line priced like a draft's legacy line must not join the draft's cohort.
            linked = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, notes="post",
                             firefly_transaction_id=904)
            draft = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, notes="post")
            session.add_all([legacy, linked, draft])
            session.flush()
            line = self.legacy_item(linked)
            session.add_all([line, self.legacy_item(draft), *(self.legacy_item(legacy, paid) for paid in (5, 5, 8))])
            session.flush()
            kept = [self.legacy_price(draft), PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day, source_type="manual",
                firefly_transaction_id=900, paid_price=5, regular_price=5,
            )]
            session.add_all([*kept, self.legacy_price(linked, receipt_item_id=line.id),
                             *(self.legacy_price(legacy, paid) for paid in (5, 5, 8))])
            session.commit()
            draft_id, kept_ids = draft.id, [price.id for price in kept]

            with self.assertNoLogs("app.services.firefly_deletions", "WARNING"):
                firefly_deletions.mirror_firefly_deletions(
                    session, firefly_deletions.FireflyDeletions(groups={900, 904}),
                )
            session.commit()
            self.assertEqual(self.stored_ids(session, Receipt), [draft_id])
            self.assertEqual(self.stored_ids(session, PriceRecord), kept_ids)

    def test_mirroring_removes_a_legacy_cohort_across_receipts_only_with_all_its_lines(self):
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            receipts = [Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, notes="Spesa",
                                firefly_transaction_id=gid) for gid in (901, 902)]
            session.add_all(receipts)
            session.flush()
            prices = [self.legacy_price(receipt) for receipt in receipts]
            session.add_all([*(self.legacy_item(receipt) for receipt in receipts), *prices])
            session.commit()
            receipt_ids, price_ids = [r.id for r in receipts], [p.id for p in prices]

            for status in ("needs_review", "verified"):
                with self.subTest(second_price_status=status):
                    prices[1].verification_status = status
                    session.commit()
                    # (b) The second receipt's identical line survives and could own either price.
                    with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                        firefly_deletions.mirror_firefly_deletions(
                            session, firefly_deletions.FireflyDeletions(groups={901}),
                        )
                    self.assertEqual(logs.output, self.kept_legacy_price_logs(price_ids, 1, 2))
                    self.assertEqual(self.stored_ids(session, Receipt), receipt_ids[1:])
                    self.assertEqual(self.stored_ids(session, PriceRecord), price_ids)
                    session.rollback()

                    # (a) With every line of the cohort gone, no line is left to own a price.
                    with self.assertNoLogs("app.services.firefly_deletions", "WARNING"):
                        firefly_deletions.mirror_firefly_deletions(
                            session, firefly_deletions.FireflyDeletions(groups={901, 902}),
                        )
                    self.assertEqual(self.stored_ids(session, Receipt), [])
                    self.assertEqual(self.stored_ids(session, PriceRecord), [])
                    session.rollback()

    def test_mirroring_keeps_legacy_prices_whose_count_differs_from_the_cohort_lines(self):
        # A surviving draft line counts too: the single price could be its.
        for lines, prices, surviving in [(1, 2, 0), (2, 1, 0), (1, 1, 1)]:
            with (
                self.subTest(lines=lines, prices=prices, surviving=surviving),
                Session(self.engine) as session,
            ):
                day = date(2024, 1, lines + 2 * surviving)
                receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5 * lines,
                                  firefly_transaction_id=910 + day.day)
                draft = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5 * surviving)
                session.add_all([receipt, draft])
                session.flush()
                records = [self.legacy_price(receipt) for _ in range(prices)]
                session.add_all([*(self.legacy_item(receipt) for _ in range(lines)),
                                 *(self.legacy_item(draft) for _ in range(surviving)), *records])
                session.commit()
                receipt_id, price_ids = receipt.id, [p.id for p in records]

                with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                    firefly_deletions.mirror_firefly_deletions(
                        session, firefly_deletions.FireflyDeletions(groups={910 + day.day}),
                    )
                session.commit()
                self.assertEqual(logs.output, self.kept_legacy_price_logs(price_ids, lines, lines + surviving))
                self.assertIsNone(session.get(Receipt, receipt_id))
                self.assertEqual(
                    session.exec(select(PriceRecord.id).where(col(PriceRecord.id).in_(price_ids))
                                 .order_by(PriceRecord.id)).all(),
                    price_ids,
                )

    def review_queue(self) -> dict:
        return self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()

    def backlog_review_count(self) -> int:
        return self.client.get("/api/v1/firefly-sync/backlog").json()["refund_review_count"]

    def delete_orphan_prices(self, price_ids: list[int]) -> httpx2.Response:
        return self.client.post("/api/v1/firefly-sync/backlog/orphan-prices/delete",
                                json={"price_record_ids": price_ids})

    def stored_price_ids(self) -> list[int]:
        with Session(self.engine) as session:
            return self.stored_ids(session, PriceRecord)

    def test_review_writes_report_a_busy_database_as_503(self):
        db_path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "busy.db"
        holder = create_engine(f"sqlite:///{db_path}")
        fast_fail = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False, "timeout": 0})
        self.addCleanup(holder.dispose)
        self.addCleanup(fast_fail.dispose)
        SQLModel.metadata.create_all(holder)

        def fast_fail_session():
            with Session(fast_fail) as session:
                yield session

        app.dependency_overrides[get_session] = fast_fail_session
        requests = [
            ("post", "/api/v1/firefly-sync/backlog/orphan-prices/delete", {"price_record_ids": [1]}),
            ("put", "/api/v1/firefly-sync/backlog/refund-reviews/1", {"receipt_item_id": 1}),
            ("put", "/api/v1/firefly-sync/backlog/refund-reviews/1/partial-refund", {"none_of_these": True}),
            ("put", "/api/v1/firefly-sync/backlog/refund-reviews/lines/1/partial-return", {"journal_ids": [1]}),
        ]
        with holder.connect() as lock:
            lock.exec_driver_sql("BEGIN IMMEDIATE")
            for method, url, body in requests:
                with self.subTest(url=url):
                    response = self.client.request(method, url, json=body)
                    self.assertEqual((response.status_code, response.json()),
                                     (503, {"detail": "The database is busy; retry the request"}))

    def test_orphan_price_deletion_rejects_more_prices_than_one_request_may_carry(self):
        self.assertEqual(self.delete_orphan_prices(list(range(1, 502))).status_code, 422)
        self.assertEqual(self.delete_orphan_prices(list(range(1, 501))).status_code, 404)

    def test_history_and_full_sync_complete_when_attachment_cleanup_cannot_check_references(self):
        root = self.attachment_storage({"aa/56.jpg": b"56", "aa/57.jpg": b"57"})
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()

        def fail_reference_check(conn, cursor, statement, parameters, context, executemany):
            if "stored_path IN" in statement:
                raise OperationalError(statement, parameters, sqlite3.OperationalError("disk I/O error"))

        def handler(req):
            if req.url.path.startswith("/api/v1/transactions/"):
                return httpx2.Response(404)
            return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})

        remote = self.use_firefly_transport(handler)
        self.enterContext(patch("app.services.refund_accounts.firefly_client", remote))
        urls = ["/api/v1/accounts/refund-mappings/90/history", "/api/v1/firefly-sync/transactions?mode=full"]
        for group_id, url in zip((56, 57), urls, strict=True):
            with self.subTest(url=url):
                with Session(self.engine) as session:
                    receipt = Receipt(firefly_account_id=20, firefly_transaction_id=group_id)
                    session.add(receipt)
                    session.flush()
                    session.add(self.attachment(receipt.id, f"aa/{group_id}.jpg"))
                    session.add(FireflySyncedSplit(
                        transaction_journal_id=group_id * 10, firefly_transaction_id=group_id, tx_type="withdrawal",
                        tx_date=date(2024, 1, 1), amount_cents=500, description="Item", normalized_description="item",
                        firefly_source_account_id=1, firefly_expense_account_id=90,
                    ))
                    session.commit()

                event.listen(self.engine, "before_cursor_execute", fail_reference_check)
                try:
                    with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                        result = self.client.post(url)
                finally:
                    event.remove(self.engine, "before_cursor_execute", fail_reference_check)

                self.assertEqual(result.status_code, 200, result.text)
                self.assertIn(
                    "WARNING:app.services.firefly_deletions:Could not check attachment references; "
                    f"keeping attachment files ['aa/{group_id}.jpg']: disk I/O error",
                    logs.output,
                )
                self.assertEqual((root / f"aa/{group_id}.jpg").read_bytes(), str(group_id).encode())
                with Session(self.engine) as session:
                    self.assertEqual(session.exec(select(Receipt)).all(), [])
                    self.assertEqual(session.get(RefundAccountMapping, 90).history_status, "completed")

    def test_orphan_price_case_follows_a_partly_mirrored_cohort_until_one_price_is_deleted(self):
        for deleted in (0, 1):
            with self.subTest(deleted=deleted):
                day = date(2024, 2, 1 + deleted)
                with Session(self.engine) as session:
                    receipts = [Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, notes="Spesa",
                                        firefly_transaction_id=920 + 2 * deleted + i) for i in range(2)]
                    session.add_all(receipts)
                    session.flush()
                    lines = [self.legacy_item(receipt) for receipt in receipts]
                    prices = [self.legacy_price(receipt, verification_status=status)
                              for receipt, status in zip(receipts, ("verified", "needs_review"), strict=True)]
                    session.add_all([*lines, *prices])
                    session.commit()
                    price_ids = [price.id for price in prices]
                    survivor = {"receipt_id": receipts[1].id, "receipt_item_id": lines[1].id, "paid_price": 5.0}
                    with self.assertLogs("app.services.firefly_deletions", "WARNING"):
                        firefly_deletions.mirror_firefly_deletions(
                            session, firefly_deletions.FireflyDeletions(groups={receipts[0].firefly_transaction_id}),
                        )
                    session.commit()
                    before = self.stored_ids(session, PriceRecord)

                self.assertEqual(self.review_queue(), {"total": 1, "items": [{
                    "kind": "orphan_price", "journal_ids": [], "store_account_id": 20,
                    "purchase_date": str(day), "description": "Mele Rosse Bio", "amount": None,
                    "firefly_transaction_id": None, "receipt_id": None, "receipt_item_id": None,
                    "merge_group_id": None, "candidates": [], "lines": [survivor],
                    "prices": [
                        {"price_record_id": price_ids[0], "paid_price": 5.0, "verification_status": "verified",
                         "notes": "Spesa"},
                        {"price_record_id": price_ids[1], "paid_price": 5.0, "verification_status": "needs_review",
                         "notes": "Spesa"},
                    ],
                    "orphan_count": 1,
                }]})
                self.assertEqual(self.backlog_review_count(), 1)

                self.assertEqual(self.delete_orphan_prices(price_ids).status_code, 409)
                self.assertEqual(self.stored_price_ids(), before)
                res = self.delete_orphan_prices([price_ids[deleted]])
                self.assertEqual(res.status_code, 204, res.text)
                self.assertEqual(self.review_queue(), {"total": 0, "items": []})
                self.assertEqual(self.backlog_review_count(), 0)
                self.assertEqual(self.stored_price_ids(), [pid for pid in before if pid != price_ids[deleted]])

    def test_orphan_price_case_without_remaining_lines_lets_every_price_go(self):
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=date(2024, 2, 10), total_amount=5,
                              firefly_transaction_id=930)
            session.add(receipt)
            session.flush()
            prices = [self.legacy_price(receipt) for _ in range(2)]
            session.add_all([self.legacy_item(receipt), *prices])
            session.commit()
            price_ids = [price.id for price in prices]
            with self.assertLogs("app.services.firefly_deletions", "WARNING"):
                firefly_deletions.mirror_firefly_deletions(session, firefly_deletions.FireflyDeletions(groups={930}))
            session.commit()

        case, = self.review_queue()["items"]
        self.assertEqual((case["lines"], [p["price_record_id"] for p in case["prices"]], case["orphan_count"]),
                         ([], price_ids, 2))
        res = self.delete_orphan_prices(price_ids)
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self.review_queue(), {"total": 0, "items": []})
        self.assertEqual(self.stored_price_ids(), [])

    def test_orphan_price_deletion_rechecks_the_group_and_deletes_nothing_on_rejection(self):
        days = [date(2024, 3, d) for d in (1, 2, 3)]
        with Session(self.engine) as session:
            # Unbalanced before any deletion: one draft line, three prices; then one line, two prices.
            # The third day is balanced. Linked, manual and sync prices share the first group's store, day and product.
            drafts = [Receipt(firefly_account_id=20, purchase_date=day, total_amount=5) for day in days]
            linked = Receipt(firefly_account_id=20, purchase_date=days[0], total_amount=5, firefly_transaction_id=950)
            session.add_all([*drafts, linked])
            session.flush()
            linked_line = self.legacy_item(linked)
            session.add_all([linked_line, *(self.legacy_item(draft) for draft in drafts)])
            session.flush()
            orphans = [self.legacy_price(drafts[0]) for _ in range(3)]
            other = [self.legacy_price(drafts[1]) for _ in range(2)]
            balanced = self.legacy_price(drafts[2])
            outsiders = [
                self.legacy_price(linked, receipt_item_id=linked_line.id),
                self.legacy_price(drafts[0], source_type="manual"),
                self.legacy_price(drafts[0], source_type="firefly_sync", transaction_journal_id=9501,
                                  firefly_transaction_id=950),
            ]
            session.add_all([*orphans, *other, balanced, *outsiders])
            session.commit()
            orphans, other = [p.id for p in orphans], [p.id for p in other]
            balanced, outsiders = balanced.id, [p.id for p in outsiders]
            stored = self.stored_ids(session, PriceRecord)

        queue = self.review_queue()
        self.assertEqual(
            [(c["kind"], c["purchase_date"], [p["price_record_id"] for p in c["prices"]], c["orphan_count"])
             for c in queue["items"]],
            [("orphan_price", str(days[0]), orphans, 2), ("orphan_price", str(days[1]), other, 1)],
        )
        self.assertEqual(self.backlog_review_count(), 2)

        for price_ids, status in [
            *(([outsider], 409) for outsider in [*outsiders, balanced]),
            ([orphans[0], other[0]], 409),
            (orphans, 409),
            ([orphans[0], 999_999], 404),
            ([], 422), ([orphans[0], orphans[0]], 422), ([0], 422), ([-1], 422),
        ]:
            with self.subTest(price_ids=price_ids):
                self.assertEqual(self.delete_orphan_prices(price_ids).status_code, status)
        self.assertEqual(self.stored_price_ids(), stored)

        # The case offered two prices; another request deleted one before this confirmation.
        self.assertEqual(self.delete_orphan_prices([orphans[0]]).status_code, 204)
        self.assertEqual(self.delete_orphan_prices(orphans[1:]).status_code, 409)
        self.assertEqual(self.delete_orphan_prices([orphans[0]]).status_code, 404)
        self.assertEqual(self.stored_price_ids(), stored[1:])
        self.assertEqual(self.delete_orphan_prices([orphans[1]]).status_code, 204)
        self.assertEqual([c["prices"][0]["price_record_id"] for c in self.review_queue()["items"]], [other[0]])

    def test_orphan_price_case_groups_by_store_day_and_product_so_a_corrected_price_keeps_its_line(self):
        day = date(2024, 4, 10)
        with Session(self.engine) as session:
            gone, twin = (Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, notes="Spesa",
                                  firefly_transaction_id=group) for group in (960, 961))
            kept = Receipt(firefly_account_id=20, purchase_date=day, total_amount=4, notes="Spesa")
            session.add_all([gone, twin, kept])
            session.flush()
            twin_line, kept_line = self.legacy_item(twin), self.legacy_item(kept, paid=4)
            prices = [self.legacy_price(gone), self.legacy_price(twin), self.legacy_price(kept, paid=4)]
            session.add_all([self.legacy_item(gone), twin_line, kept_line, *prices])
            session.commit()
            (gone_id, twin_id, kept_id), lines = [p.id for p in prices], [
                {"receipt_id": line.receipt_id, "receipt_item_id": line.id, "paid_price": line.paid_price}
                for line in (twin_line, kept_line)
            ]

        # Reviewing a price changes its pricing key, never its line, store, day or product.
        res = self.client.patch(f"/api/v1/prices/{kept_id}",
                                json={"quantity": 0.5, "unit": "kg", "notes": "Spesa corretta"})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.review_queue(), {"total": 0, "items": []})

        with Session(self.engine) as session:
            with self.assertLogs("app.services.firefly_deletions", "WARNING"):
                firefly_deletions.mirror_firefly_deletions(session, firefly_deletions.FireflyDeletions(groups={960}))
            session.commit()

        case, = self.review_queue()["items"]
        self.assertEqual(
            (case["lines"], [(p["price_record_id"], p["paid_price"]) for p in case["prices"]], case["orphan_count"]),
            (lines, [(gone_id, 5.0), (twin_id, 5.0), (kept_id, 4.0)], 1),
        )
        self.assertEqual(self.delete_orphan_prices([gone_id, kept_id]).status_code, 409)
        res = self.delete_orphan_prices([gone_id])
        self.assertEqual(res.status_code, 204, res.text)
        self.assertEqual(self.review_queue(), {"total": 0, "items": []})
        self.assertEqual(self.stored_price_ids(), [twin_id, kept_id])

    def test_orphan_and_unmatched_price_cases_of_one_refunded_cohort_resolve_together(self):
        day = date(2024, 4, 1)
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=940)
            session.add_all([receipt, RefundAccountMapping(liability_account_id=90, store_account_id=20)])
            session.flush()
            prices = [self.legacy_price(receipt) for _ in range(2)]
            session.add_all([self.legacy_item(receipt), *prices, FireflySyncedSplit(
                transaction_journal_id=9401, firefly_transaction_id=940, tx_date=day, amount_cents=500,
                description="Mele Rosse Bio", normalized_description="mele rosse bio",
                firefly_expense_account_id=90, firefly_source_account_id=1,
            )])
            session.commit()
            price_ids = [price.id for price in prices]

        self.assertEqual([c["kind"] for c in self.review_queue()["items"]], ["orphan_price", "unmatched_price"])
        self.assertEqual(self.backlog_review_count(), 2)
        res = self.delete_orphan_prices([price_ids[1]])
        self.assertEqual(res.status_code, 204, res.text)
        # One line, one identical price: the cohort is interchangeable again.
        self.assertEqual(self.review_queue(), {"total": 0, "items": []})

    def test_full_sync_rereads_receipt_groups_without_cached_journals(self):
        before = datetime(2024, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            missing = Receipt(firefly_account_id=20, firefly_transaction_id=900)
            session.add_all([
                missing,
                Receipt(firefly_account_id=20, firefly_transaction_id=901),
                Receipt(firefly_account_id=20, firefly_transaction_id=902,
                        firefly_voucher_transaction_id=903, payment_mode="split_vouchers"),
                Receipt(firefly_account_id=20),
                FireflySyncState(last_full_sync_at=before, modification_scan_started_at=before),
            ])
            session.flush()
            session.add(RetiredReceiptPush(receipt_id=missing.id, firefly_transaction_id=904))
            for jid, gid in [(9021, 902), (9041, 904)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=gid, tx_date=before.date(),
                    amount_cents=500, description="Old", normalized_description="old",
                ))
            session.commit()

        rereads = []

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions":
                return httpx2.Response(200, json={
                    "data": [self.group(901, (9011, "withdrawal", 1, 20))],
                    "meta": {"pagination": {"total_pages": 1}},
                })
            gid = int(req.url.path.rsplit("/", 1)[1])
            self.assertIn(gid, (900, 902, 903))
            rereads.append(gid)
            if gid == 903:
                return httpx2.Response(200, json={"data": self.group(903, (9031, "withdrawal", 2, 20))})
            return httpx2.Response(404)

        remote = self.use_firefly_transport(handler)

        async def read(full):
            with Session(self.engine) as session:
                return await read_sync_journals(
                    remote, session, full=full, start=None, cursor=before, mappings=[],
                )

        incoming, deleted = self.client.portal.call(read, True)
        self.assertCountEqual(rereads, [900, 902, 903])
        self.assertEqual(set(incoming), {9011, 9031})
        self.assertEqual(deleted.groups, {900, 902})
        self.assertEqual(deleted.journals, {9021})
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(FireflySyncedSplit.transaction_journal_id)).all(), [9021, 9041])

        rereads.clear()
        incoming, deleted = self.client.portal.call(read, False)
        self.assertEqual(rereads, [])
        self.assertEqual(set(incoming), {9011})
        self.assertEqual((deleted.groups, deleted.journals), (set(), set()))

        result = self.client.post("/api/v1/firefly-sync/transactions?mode=full")
        self.assertEqual(result.status_code, 200, result.text)
        with Session(self.engine) as session:
            # The never-cached group 900 is confirmed gone: its receipt and retired copy 9041 go too.
            self.assertEqual(session.exec(select(Receipt.firefly_transaction_id).order_by(Receipt.id)).all(),
                             [901, 902, None])
            self.assertEqual(session.exec(select(FireflySyncedSplit.transaction_journal_id)
                                          .order_by(FireflySyncedSplit.transaction_journal_id)).all(), [9011, 9031])

    def test_full_sync_preserves_data_when_group_deletion_is_not_confirmed(self):
        before = datetime(2024, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(
                last_full_sync_at=before, last_incremental_sync_at=before,
                modification_scan_started_at=before, high_watermark_date=before.date(),
            ))
            receipt = Receipt(firefly_account_id=20, purchase_date=before.date(), total_amount=5,
                              firefly_transaction_id=900)
            session.add(receipt)
            session.flush()
            line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=5,
                               regular_price=5, line_total=5)
            session.add(line)
            session.flush()
            session.add_all([
                FireflySyncedSplit(
                    transaction_journal_id=1234, firefly_transaction_id=900, tx_date=before.date(),
                    amount_cents=500, description="Old", normalized_description="old",
                    firefly_expense_account_id=20, linked_product_id=self.product_id,
                ),
                PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=before.date(),
                    transaction_journal_id=1234, source_type="firefly_sync", paid_price=5, regular_price=5,
                ),
                PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=before.date(),
                    receipt_item_id=line.id, source_type="receipt", paid_price=5, regular_price=5,
                ),
                ReceiptItemJournal(transaction_journal_id=1234, receipt_item_id=line.id,
                                   firefly_transaction_id=900),
            ])
            session.commit()

        def stored():
            with Session(self.engine) as session:
                return (
                    {s.transaction_journal_id: s.model_dump() for s in session.exec(select(FireflySyncedSplit))},
                    {p.id: p.model_dump() for p in session.exec(select(PriceRecord))},
                    {l.transaction_journal_id: l.model_dump() for l in session.exec(select(ReceiptItemJournal))},
                    session.get(FireflySyncState, 1).model_dump(),
                )

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions/900":
                if isinstance(response, httpx2.HTTPError):
                    raise response
                return response
            self.assertEqual(req.url.path, "/api/v1/transactions")
            return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})

        self.use_firefly_transport(handler)
        responses = [
            ("wrong_group_id", httpx2.Response(200, json={"data": self.group(901, (1235, "withdrawal", 1, 20))})),
            ("missing_data", httpx2.Response(200, json={})),
            ("null_data", httpx2.Response(200, json={"data": None})),
            ("array_body", httpx2.Response(200, json=[])),
            ("null_body", httpx2.Response(200, content=b"null")),
            ("array_data", httpx2.Response(200, json={"data": []})),
            ("scalar_data", httpx2.Response(200, json={"data": False})),
            ("invalid_json", httpx2.Response(200, content=b'{"data":')),
            ("invalid_encoding", httpx2.Response(200, content=b"\xff")),
            ("empty_group", httpx2.Response(200, json={"data": self.group(900)})),
            ("server_error", httpx2.Response(503)),
            ("network_error", httpx2.ConnectError("Firefly unavailable")),
        ]
        for cached in (True, False):
            if not cached:
                with Session(self.engine) as session:
                    session.delete(session.exec(select(FireflySyncedSplit)).one())
                    session.commit()
            initial = stored()
            for case, response in responses:
                result = self.client.post("/api/v1/firefly-sync/transactions?mode=full")
                self.assertEqual(result.status_code, 502, f"{case}, cached={cached}: {result.text}")
                self.assertEqual(stored(), initial, (case, cached))

    def test_full_sync_removes_copies_of_journals_deleted_in_firefly_but_fails_on_server_errors(self):
        before = datetime(2024, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=before))
            merge = SplitMergeGroup(product_id=self.product_id)
            receipt = Receipt(firefly_account_id=20, purchase_date=before.date(), total_amount=5,
                              firefly_transaction_id=901)
            session.add_all([merge, receipt])
            session.flush()
            line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=5,
                               regular_price=5, line_total=5)
            session.add(line)
            session.flush()
            session.add(ReceiptItemJournal(transaction_journal_id=1235, receipt_item_id=line.id,
                                           firefly_transaction_id=901))
            merge_id = merge.id
            for jid, gid, merged in [(1234, 900, False), (1235, 901, False), (1237, 902, True), (1238, 902, True)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=gid, tx_date=before.date(),
                    amount_cents=500, description="Old", normalized_description="old",
                    firefly_expense_account_id=20, linked_product_id=self.product_id,
                    merge_group_id=merge_id if merged else None,
                ))
            for source, jid, price, extra in [
                ("firefly_sync", 1234, 4, {}), ("firefly_sync", 1237, 5, {"merged_into_group_id": merge_id}),
                ("firefly_sync", 1238, 5, {"merged_into_group_id": merge_id}),
                ("merged_firefly_sync", None, 10, {"merge_group_id": merge_id}),
                ("receipt", None, 5, {"receipt_item_id": line.id}), ("manual", None, 9, {}),
            ]:
                session.add(PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=before.date(),
                    transaction_journal_id=jid, source_type=source, paid_price=price, regular_price=price, **extra,
                ))
            session.commit()
        status = 503

        def handler(req):
            path = req.url.path
            if path == "/api/v1/transactions/900":
                return httpx2.Response(status)
            if path == "/api/v1/transactions/901":  # the group survives, journal 1235 was deleted
                return httpx2.Response(200, json={"data": self.group(901, (1236, "transfer", 1, 3))})
            if path == "/api/v1/transactions/902":
                return httpx2.Response(404)
            self.assertEqual(path, "/api/v1/transactions")
            return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})

        def stored():
            with Session(self.engine) as session:
                return (
                    session.exec(select(FireflySyncedSplit.transaction_journal_id)
                                 .order_by(FireflySyncedSplit.transaction_journal_id)).all(),
                    sorted((p.source_type, p.transaction_journal_id or 0, p.paid_price)
                           for p in session.exec(select(PriceRecord))),
                    session.exec(select(ReceiptItemJournal.transaction_journal_id)).all(),
                    len(session.exec(select(ReceiptItem)).all()),
                    session.get(FireflySyncState, 1).modification_scan_started_at,
                )

        self.use_firefly_transport(handler)
        sync = "/api/v1/firefly-sync/transactions?mode=full"
        initial = stored()
        self.assertEqual(self.client.post(sync).status_code, 502)
        self.assertEqual(stored(), initial)
        status = 404
        with self.assertLogs("app.services.firefly_deletions", "INFO") as logs:
            result = self.client.post(sync)
        self.assertEqual(result.status_code, 200, result.text)
        splits, prices, links, lines, cursor = stored()
        self.assertEqual(splits, [])
        self.assertEqual(prices, [("manual", 0, 9), ("receipt", 0, 5)])
        self.assertEqual([r.getMessage() for r in logs.records if r.levelname == "INFO"],
                         [f"Staging merge dissolution: merge_group_id={merge_id}"])
        self.assertEqual((links, lines), ([], 1))
        self.assertIsNotNone(cursor)

    def receipt_data(self) -> dict[str, list]:
        """Rows whole-receipt mirroring may remove, and the cached journal IDs."""
        with Session(self.engine) as session:
            data = {
                model.__name__: [row.model_dump() for row in session.exec(select(model))]
                for model in (Receipt, ReceiptItem, PriceRecord, ReceiptItemJournal, ReceiptAttachment,
                              RetiredReceiptPush)
            }
            data["cached"] = sorted(session.exec(select(FireflySyncedSplit.transaction_journal_id)))
            return data

    def spending_and_price_history(self) -> tuple[float, int, int]:
        stats = self.client.get("/api/v1/analytics/tags").json()
        history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["records"]
        return stats["total_spend"], stats["total_purchases"], len(history)

    def test_full_sync_mirrors_whole_receipt_deletions_once(self):
        root = self.attachment_storage({"aa/gone.jpg": b"gone", "bb/shared.jpg": b"shared"})
        day = date(2024, 1, 1)
        before = datetime(2024, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=before, modification_scan_started_at=before))
            gone = Receipt(firefly_account_id=20, purchase_date=day, total_amount=10, firefly_transaction_id=900)
            # Never cached; its card and voucher groups are both gone.
            split = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, payment_mode="split_vouchers",
                            firefly_transaction_id=902, firefly_voucher_transaction_id=903,
                            source_account_id=1, voucher_account_id=2, voucher_count=1)
            # Only the voucher group is gone: a partial deletion, left whole until slice 3.
            half = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, payment_mode="split_vouchers",
                           firefly_transaction_id=906, firefly_voucher_transaction_id=907,
                           source_account_id=1, voucher_account_id=2, voucher_count=1)
            complete = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=901)
            draft = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5)
            session.add_all([gone, split, half, complete, draft])
            session.flush()
            for receipt, count in [(gone, 2), (split, 1), (half, 1), (complete, 1), (draft, 1)]:
                for index in range(count):
                    line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id,
                                       paid_price=5, regular_price=5, line_total=5)
                    session.add(line)
                    session.flush()
                    session.add(PriceRecord(
                        receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20,
                        recorded_date=day, source_type="receipt", paid_price=5, regular_price=5,
                        normalized_unit_price=5,
                    ))
                    if receipt is gone:
                        session.add(ReceiptItemJournal(transaction_journal_id=9000 + index, receipt_item_id=line.id,
                                                       firefly_transaction_id=900))
            # Group 904 was retired by a forced re-push of `gone`.
            for jid in (9000, 9001, 9041):
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_type="withdrawal",
                    tx_date=day, amount_cents=500, description=f"Item {jid}", normalized_description=f"item {jid}",
                    firefly_source_account_id=1, firefly_expense_account_id=20, linked_product_id=self.product_id,
                ))
            shared = self.attachment(complete.id, "bb/shared.jpg")
            session.add_all([
                RetiredReceiptPush(firefly_transaction_id=904, receipt_id=gone.id),
                PriceRecord(product_id=self.product_id, firefly_account_id=20, recorded_date=day, source_type="manual",
                            firefly_transaction_id=900, paid_price=5, regular_price=5, normalized_unit_price=5),
                self.attachment(gone.id, "aa/gone.jpg"), self.attachment(gone.id, "bb/shared.jpg"), shared,
            ])
            session.commit()
            kept = {half.id, complete.id, draft.id}
            complete_id, shared_id = complete.id, shared.id

        rereads = []

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions":
                return httpx2.Response(200, json={"data": [
                    self.group(901, (9011, "withdrawal", 1, 20)), self.group(906, (9061, "withdrawal", 1, 20)),
                ], "meta": {"pagination": {"total_pages": 1}}})
            rereads.append(int(req.url.path.rsplit("/", 1)[1]))
            return httpx2.Response(404)

        self.use_firefly_transport(handler)
        initial = self.receipt_data()
        kept_lines = {i["id"] for i in initial["ReceiptItem"] if i["receipt_id"] in kept}
        expected = {
            "Receipt": [r for r in initial["Receipt"] if r["id"] in kept],
            "ReceiptItem": [i for i in initial["ReceiptItem"] if i["id"] in kept_lines],
            "PriceRecord": [p for p in initial["PriceRecord"]
                            if p["receipt_item_id"] in kept_lines or p["source_type"] == "manual"],
            "ReceiptItemJournal": [],
            "ReceiptAttachment": [a for a in initial["ReceiptAttachment"] if a["receipt_id"] in kept],
            "RetiredReceiptPush": [],
            "cached": [9011, 9061],
        }
        self.assertEqual(self.spending_and_price_history(), (30.0, 6, 7))

        sync = "/api/v1/firefly-sync/transactions?mode=full"
        result = self.client.post(sync)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(sorted(rereads), [900, 902, 903, 907])
        self.assertEqual(self.receipt_data(), expected)
        self.assertEqual({p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()},
                         {"bb/shared.jpg"})
        response = self.client.get(f"/api/v1/receipts/{complete_id}/attachments/{shared_id}")
        self.assertEqual((response.status_code, response.content), (200, b"shared"))
        self.assertEqual(self.spending_and_price_history(), (15.0, 3, 4))

        rereads.clear()
        result = self.client.post(sync)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(rereads, [907])
        self.assertEqual(self.receipt_data(), expected)

    def test_full_sync_keeps_a_receipt_whose_forced_repush_deleted_its_group(self):
        root = self.attachment_storage({"aa/photo.jpg": b"photo"})
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=datetime(2024, 1, 1, tzinfo=timezone.utc)))
            receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, source_account_id=1,
                              firefly_transaction_id=900)
            session.add(receipt)
            session.flush()
            line = ReceiptItem(receipt_id=receipt.id, product_id=self.product_id,
                               paid_price=5, regular_price=5, line_total=5)
            session.add(line)
            session.flush()
            session.add_all([
                PriceRecord(receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20,
                            recorded_date=day, source_type="receipt", paid_price=5, regular_price=5,
                            normalized_unit_price=5),
                self.attachment(receipt.id, "aa/photo.jpg"),
            ])
            session.commit()
            receipt_id = receipt.id
        groups = {900}

        def handler(req):
            if req.method == "POST":
                return httpx2.Response(200, json={"data": self.group(950)})
            if req.url.path == "/api/v1/transactions":
                return httpx2.Response(200, json={"data": [], "meta": {"pagination": {"total_pages": 1}}})
            gid = int(req.url.path.rsplit("/", 1)[1])
            if gid not in groups:
                return httpx2.Response(404)
            if req.method == "DELETE":
                groups.remove(gid)
                raise httpx2.ReadTimeout("Firefly deleted the group, its answer was lost", request=req)
            return httpx2.Response(200, json={"data": self.group(gid)})

        remote = self.use_firefly_transport(handler)
        self.enterContext(patch("app.api.v1.receipts.firefly_client", remote))
        self.enterContext(patch.object(remote, "resolve_expense_account_names", new_callable=AsyncMock,
                                       return_value={20: "Store"}))
        self.enterContext(patch("app.api.v1.receipts._validate_firefly_accounts", new_callable=AsyncMock,
                                return_value="Store"))
        push = f"/api/v1/receipts/{receipt_id}/push-to-firefly"
        self.assertEqual(self.client.post(push, json={"force": True}).status_code, 502)
        interrupted = self.receipt_data()
        self.assertEqual(interrupted["Receipt"][0]["firefly_transaction_id"], 900)

        result = self.client.post("/api/v1/firefly-sync/transactions?mode=full")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.receipt_data(), interrupted)
        self.assertTrue((root / "aa/photo.jpg").exists())

        retried = self.client.post(push, json={"force": True})
        self.assertEqual(retried.status_code, 200, retried.text)
        data = self.receipt_data()
        self.assertEqual(data["Receipt"][0]["firefly_transaction_id"], 950)
        self.assertEqual(data["RetiredReceiptPush"], [{"firefly_transaction_id": 900, "receipt_id": receipt_id}])
        self.assertEqual((len(data["ReceiptItem"]), len(data["PriceRecord"]), len(data["ReceiptAttachment"])),
                         (1, 1, 1))

    def test_full_sync_mirrors_legacy_prices_and_surfaces_the_orphans(self):
        self.enterContext(patch("app.services.firefly_backlog.firefly_client.resolve_expense_account_names",
                                new_callable=AsyncMock, return_value={20: "Store"}))
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=datetime(2024, 1, 1, tzinfo=timezone.utc)))
            # (a) Both receipts of one cohort are gone. (b) Only the first of another is.
            receipts = [
                Receipt(firefly_account_id=20, purchase_date=date(2024, 2, day), total_amount=5, notes="Spesa",
                        firefly_transaction_id=gid)
                for day, gid in [(1, 910), (1, 911), (2, 912), (2, 913)]
            ]
            session.add_all(receipts)
            session.flush()
            lines = [self.legacy_item(receipt) for receipt in receipts]
            prices = [self.legacy_price(receipt, verification_status=status)
                      for receipt, status in zip(receipts, ["verified", "needs_review"] * 2, strict=True)]
            session.add_all([*lines, *prices])
            session.commit()
            survivor = {"receipt_id": receipts[3].id, "receipt_item_id": lines[3].id, "paid_price": 5.0}
            orphan_ids = [price.id for price in prices[2:]]

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions":
                return httpx2.Response(200, json={"data": [self.group(913, (9131, "withdrawal", 1, 20))],
                                                 "meta": {"pagination": {"total_pages": 1}}})
            self.assertIn(req.url.path, [f"/api/v1/transactions/{gid}" for gid in (910, 911, 912)])
            return httpx2.Response(404)

        self.use_firefly_transport(handler)
        with self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
            result = self.client.post("/api/v1/firefly-sync/transactions?mode=full")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(logs.output, self.kept_legacy_price_logs(orphan_ids, 1, 2))
        with Session(self.engine) as session:
            self.assertEqual(self.stored_ids(session, Receipt), [survivor["receipt_id"]])
            self.assertEqual(self.stored_ids(session, PriceRecord), orphan_ids)
        case, = self.review_queue()["items"]
        self.assertEqual(
            (case["kind"], case["lines"], [p["price_record_id"] for p in case["prices"]], case["orphan_count"]),
            ("orphan_price", [survivor], orphan_ids, 1),
        )
        self.assertEqual(self.backlog_review_count(), 1)

    def test_full_sync_keeps_receipt_data_and_files_until_mirroring_commits(self):
        root = self.attachment_storage({"aa/gone.jpg": b"gone"})
        day = date(2024, 1, 1)
        with Session(self.engine) as session:
            start = datetime(2024, 1, 1, tzinfo=timezone.utc)
            session.add(FireflySyncState(last_full_sync_at=start, modification_scan_started_at=start))
            gone = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=900)
            session.add_all([gone, Receipt(firefly_account_id=20, purchase_date=day, total_amount=0,
                                           firefly_transaction_id=901)])
            session.flush()
            line = ReceiptItem(receipt_id=gone.id, product_id=self.product_id, paid_price=5, regular_price=5,
                               line_total=5)
            session.add_all([line, self.attachment(gone.id, "aa/gone.jpg")])
            session.flush()
            session.add(PriceRecord(receipt_item_id=line.id, product_id=self.product_id, firefly_account_id=20,
                                    recorded_date=day, source_type="receipt", paid_price=5, regular_price=5))
            session.commit()

        listed, reread, group_reads = [], None, []

        def handler(req):
            self.assertEqual(req.method, "GET")
            if req.url.path == "/api/v1/transactions":
                return httpx2.Response(200, json={"data": listed, "meta": {"pagination": {"total_pages": 1}}})
            group_reads.append(req.url.path)
            if req.url.path == "/api/v1/transactions/900":
                return httpx2.Response(404)
            self.assertEqual(req.url.path, "/api/v1/transactions/901")
            return reread

        def files():
            return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}

        self.use_firefly_transport(handler)
        initial = self.receipt_data()
        result = self.client.post("/api/v1/firefly-sync/transactions")
        self.assertEqual(result.json()["status"], "synced", result.text)
        self.assertEqual((group_reads, self.receipt_data(), files()), ([], initial, {"aa/gone.jpg": b"gone"}))

        sync = "/api/v1/firefly-sync/transactions?mode=full"
        nameless = self.group(901, (9011, "withdrawal", 1, 20))
        nameless["attributes"]["transactions"][0]["description"] = " "
        for case, reread, listed in [
            ("5xx after a 404", httpx2.Response(503), []),
            ("malformed group after a 404", httpx2.Response(200, json={"data": None}), []),
            ("cache validation error", None, [nameless]),
        ]:
            with self.subTest(case):
                self.assertEqual(self.client.post(sync).status_code, 502)
                self.assertEqual((self.receipt_data(), files()), (initial, {"aa/gone.jpg": b"gone"}))

        listed = [self.group(901, (9011, "withdrawal", 1, 20))]
        with self.engine.begin() as connection:
            connection.exec_driver_sql("CREATE TRIGGER refuse_receipt_delete BEFORE DELETE ON receipt "
                                       "BEGIN SELECT RAISE(ABORT, 'receipt delete refused'); END")
        with self.assertRaisesRegex(DBAPIError, "receipt delete refused"):
            self.client.post(sync)
        self.assertEqual((self.receipt_data(), files()), (initial, {"aa/gone.jpg": b"gone"}))
        with self.engine.begin() as connection:
            connection.exec_driver_sql("DROP TRIGGER refuse_receipt_delete")

        with (
            patch.object(Path, "unlink", autospec=True, side_effect=PermissionError("read-only")),
            self.assertLogs("app.services.firefly_deletions", "WARNING") as logs,
        ):
            result = self.client.post(sync)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(logs.output, [
            "WARNING:app.services.firefly_deletions:Could not remove attachment file aa/gone.jpg: read-only",
        ])
        self.assertEqual(files(), {"aa/gone.jpg": b"gone"})
        data = self.receipt_data()
        self.assertEqual([r["firefly_transaction_id"] for r in data["Receipt"]], [901])
        self.assertEqual((data["ReceiptItem"], data["PriceRecord"], data["ReceiptAttachment"]), ([], [], []))

    def test_full_and_incremental_sync_with_cooldown_and_backlog_counts(self):
        mock_txs = [
            {
                "id": "55",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "551",
                            "type": "withdrawal",
                            "date": "2026-11-20T10:00:00+00:00",
                            "amount": "2.40",
                            "description": "mele rosse bioo 600g",
                            "source_id": "1",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": ["Mele"],
                        },
                        {
                            "transaction_journal_id": "552",
                            "type": "withdrawal",
                            "date": "2026-11-20T10:00:00+00:00",
                            "amount": "1.50",
                            "description": "Latte Intero 1L",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        },
                    ]
                },
            },
            {
                "id": "56",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "561",
                            "type": "withdrawal",
                            "date": "2026-11-22T12:00:00+00:00",
                            "amount": "2.40",
                            "description": "mele rosse bioo 600g",
                            "destination_id": "21",
                            "destination_name": "Lidl",
                            "category_name": "Groceries",
                            "tags": ["Bio"],
                        },
                        {
                            "transaction_journal_id": "562",
                            "type": "withdrawal",
                            "date": "2026-11-22T12:00:00+00:00",
                            "amount": "800.00",
                            "description": "Affitto Novembre",
                            "destination_id": "30",
                            "destination_name": "Landlord",
                            "category_name": None,
                            "tags": [],
                        },
                    ]
                },
            },
        ]

        # Incremental before initial full sync reports requires_full_sync
        inc_before = self.client.post("/api/v1/firefly-sync/transactions?mode=incremental")
        self.assertEqual(inc_before.status_code, 200)
        self.assertEqual(inc_before.json()["status"], "requires_full_sync")

        with patch(
            "app.api.v1.firefly_sync.firefly_client.get_all_transactions",
            new=AsyncMock(return_value=mock_txs),
        ):
            full_resp = self.client.post("/api/v1/firefly-sync/transactions?mode=full")

        self.assertEqual(full_resp.status_code, 200)
        self.assertEqual(full_resp.json()["status"], "synced")
        self.assertEqual(full_resp.json()["splits_upserted"], 4)
        with Session(self.engine) as session:
            synced_split = session.exec(
                select(FireflySyncedSplit).where(
                    FireflySyncedSplit.transaction_journal_id == 551
                )
            ).one()
            self.assertEqual(synced_split.firefly_source_account_id, 1)

        # Immediate incremental call hits 60s cooldown without querying Firefly
        inc_cooldown = self.client.post("/api/v1/firefly-sync/transactions?mode=incremental")
        self.assertEqual(inc_cooldown.status_code, 200)
        self.assertEqual(inc_cooldown.json()["status"], "skipped_cooldown")

        # Backlog returns category counts & grouped occurrences
        backlog_resp = self.client.get("/api/v1/firefly-sync/backlog")
        self.assertEqual(backlog_resp.status_code, 200)
        backlog = backlog_resp.json()
        self.assertEqual(backlog["total_unassociated"], 4)
        cat_counts = {c["category_name"]: c["count"] for c in backlog["category_counts"]}
        self.assertEqual(cat_counts["Groceries"], 3)
        self.assertEqual(cat_counts[None], 1)

        # Filter by Groceries
        groceries_resp = self.client.get("/api/v1/firefly-sync/backlog?category=Groceries")
        groups = groceries_resp.json()["groups"]
        self.assertEqual(len(groups), 2)
        self.assertEqual(groups[0]["sample_description"], "mele rosse bioo 600g")
        self.assertEqual(groups[0]["occurrence_count"], 2)
        self.assertEqual(groups[0]["total_amount"], 4.8)
        self.assertEqual(set(groups[0]["sample_tags"]), {"Mele", "Bio"})

        # Ignore rent transaction
        ignore_resp = self.client.post(
            "/api/v1/firefly-sync/backlog/ignore",
            json={"transaction_journal_ids": [562], "ignored": True},
        )
        self.assertEqual(ignore_resp.status_code, 200)
        after_ignore = self.client.get("/api/v1/firefly-sync/backlog").json()
        self.assertEqual(after_ignore["total_unassociated"], 3)
        self.assertEqual(after_ignore["ignored_count"], 1)

    def _wait_for_job(self, job_id: int, timeout: float = 3.0) -> dict:
        deadline = time.monotonic() + timeout
        last_body = {}
        while time.monotonic() < deadline:
            resp = self.client.get(f"/api/v1/firefly-sync/jobs/{job_id}")
            self.assertEqual(resp.status_code, 200)
            last_body = resp.json()
            if last_body["status"] in {"completed", "completed_with_errors", "failed"}:
                return last_body
            time.sleep(0.02)
        self.fail(f"Job {job_id} did not finish within {timeout}s; last state: {last_body}")

    def test_link_backlog_safely_preserves_sibling_splits_and_upserts_price_records(self):
        with Session(self.engine) as session:
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=551,
                        firefly_transaction_id=55,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 20),
                        amount_cents=240,
                        description="mele rosse bioo 600g",
                        normalized_description="mele rosse bioo 600g",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Groceries",
                        tags_json="[]",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=552,
                        firefly_transaction_id=55,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 20),
                        amount_cents=150,
                        description="Latte Intero 1L",
                        normalized_description="latte intero 1l",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Groceries",
                        tags_json="[]",
                    ),
                ]
            )
            session.commit()

        captured_puts = []

        async def mock_get_tx(tx_id):
            return {
                "id": str(tx_id),
                "attributes": {
                    "group_title": "Conad - 2026-11-20",
                    "transactions": [
                        {"transaction_journal_id": "551", "description": "mele rosse bioo 600g"},
                        {"transaction_journal_id": "552", "description": "Latte Intero 1L"},
                    ]
                },
            }

        async def mock_put_tx(tx_id, payload):
            captured_puts.append((tx_id, payload))
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            link_resp = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={
                    "product_id": self.product_id,
                    "transaction_journal_ids": [551],
                },
            )
            self.assertEqual(link_resp.status_code, 202)
            job_init = link_resp.json()
            self.assertEqual(job_init["job_type"], "backlog_link")
            self.assertEqual(job_init["product_id"], self.product_id)
            body = self._wait_for_job(job_init["id"])

        self.assertEqual(body["status"], "completed")
        self.assertEqual(body["linked_splits"], 1)
        self.assertEqual(body["updated_transactions"], 1)
        self.assertEqual(body["failed_transactions"], [])

        # Verify PUT payload preserved sibling split 552 and updated split 551
        self.assertEqual(len(captured_puts), 1)
        tx_id, put_payload = captured_puts[0]
        self.assertEqual(tx_id, 55)
        self.assertEqual(put_payload["apply_rules"], False)
        self.assertEqual(put_payload["fire_webhooks"], False)
        self.assertEqual(put_payload["group_title"], "Conad - 2026-11-20")
        tx_splits = put_payload["transactions"]
        self.assertEqual(len(tx_splits), 2)
        by_jid = {s["transaction_journal_id"]: s for s in tx_splits}
        self.assertEqual(by_jid[552], {"transaction_journal_id": 552})
        self.assertEqual(by_jid[551]["description"], "Mele Rosse Bio 600g")
        self.assertEqual(by_jid[551]["category_name"], "Groceries")
        self.assertEqual(set(by_jid[551]["tags"]), {"Mele", "Frutta", "Bio"})

        # Verify alias and deduplicated PriceRecord created
        with Session(self.engine) as session:
            aliases = session.exec(select(ItemFireflyAlias)).all()
            self.assertEqual(len(aliases), 1)
            self.assertEqual(aliases[0].normalized_description, "mele rosse bioo 600g")
            prices = session.exec(select(PriceRecord)).all()
            self.assertEqual(len(prices), 1)
            self.assertEqual(prices[0].transaction_journal_id, 551)
            self.assertEqual(prices[0].paid_price, 2.40)
            self.assertEqual(prices[0].normalized_unit_price, 4.0)  # 2.40 / 0.6kg

    def test_explicit_propagate_updates_linked_firefly_splits_after_product_edit(self):
        with Session(self.engine) as session:
            session.add(
                FireflySyncedSplit(
                    transaction_journal_id=701,
                    firefly_transaction_id=70,
                    tx_type="withdrawal",
                    tx_date=date(2026, 11, 21),
                    amount_cents=250,
                    description="Mele Rosse Bio 600g",
                    normalized_description="mele rosse bio 600g",
                    firefly_expense_account_id=20,
                    firefly_expense_account_name="Conad",
                    firefly_category_name="Groceries",
                    tags_json='["Mele", "Bio", "Frutta"]',
                    linked_product_id=self.product_id,
                )
            )
            session.commit()

        # PATCH product does NOT call Firefly automatically
        patch_resp = self.client.patch(
            f"/api/v1/products/{self.product_id}",
            json={"name": "Mele Rosse Melinda Bio"},
        )
        self.assertEqual(patch_resp.status_code, 200)
        self.assertEqual(patch_resp.json()["affected_firefly_count"], 1)
        self.assertEqual(patch_resp.json()["firefly_description"], "Mele Rosse Melinda Bio 600g")

        captured_puts = []

        async def mock_get_tx(tx_id):
            return {
                "id": str(tx_id),
                "attributes": {
                    "transactions": [{"transaction_journal_id": "701", "description": "Mele Rosse Bio 600g"}]
                },
            }

        async def mock_put_tx(tx_id, payload):
            captured_puts.append((tx_id, payload))
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            prop_resp = self.client.post(f"/api/v1/products/{self.product_id}/propagate-firefly")
            self.assertEqual(prop_resp.status_code, 202)
            prop_job = self._wait_for_job(prop_resp.json()["id"])

        self.assertEqual(prop_job["status"], "completed")
        self.assertEqual(prop_job["updated_transactions"], 1)
        self.assertEqual(
            captured_puts[0][1]["transactions"][0]["description"],
            "Mele Rosse Melinda Bio 600g",
        )

    def test_backlog_status_filter_linked_ignored_and_unlink(self):
        with Session(self.engine) as session:
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=801,
                        firefly_transaction_id=80,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 21),
                        amount_cents=240,
                        description="Mele Rosse Bio 600g",
                        normalized_description="mele rosse bio 600g",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Groceries",
                        tags_json="[]",
                        linked_product_id=self.product_id,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=802,
                        firefly_transaction_id=80,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 21),
                        amount_cents=500,
                        description="Bolletta Luce",
                        normalized_description="bolletta luce",
                        firefly_expense_account_id=21,
                        firefly_expense_account_name="Enel",
                        firefly_category_name="Utilities",
                        tags_json="[]",
                        is_ignored=True,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=803,
                        firefly_transaction_id=81,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 22),
                        amount_cents=120,
                        description="Acqua Naturale",
                        normalized_description="acqua naturale",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Groceries",
                        tags_json="[]",
                    ),
                ]
            )
            session.commit()

        # Default (unassociated) hides linked (801) and ignored (802)
        unassoc = self.client.get("/api/v1/firefly-sync/backlog").json()
        self.assertEqual(unassoc["total_unassociated"], 1)
        self.assertEqual(unassoc["linked_count"], 1)
        self.assertEqual(unassoc["ignored_count"], 1)
        self.assertEqual(len(unassoc["groups"]), 1)
        self.assertEqual(unassoc["groups"][0]["sample_description"], "Acqua Naturale")

        # Linked tab shows 801 with linked_product_name
        linked = self.client.get("/api/v1/firefly-sync/backlog?status=linked").json()
        self.assertEqual(len(linked["groups"]), 1)
        self.assertEqual(linked["groups"][0]["linked_product_id"], self.product_id)
        self.assertEqual(linked["groups"][0]["linked_product_name"], "Mele Rosse Bio")

        # Ignored tab shows 802
        ignored = self.client.get("/api/v1/firefly-sync/backlog?status=ignored").json()
        self.assertEqual(len(ignored["groups"]), 1)
        self.assertEqual(ignored["groups"][0]["sample_description"], "Bolletta Luce")

        # Unlink 801 returns it to unassociated backlog
        unlink_resp = self.client.post(
            "/api/v1/firefly-sync/backlog/unlink",
            json={"transaction_journal_ids": [801]},
        )
        self.assertEqual(unlink_resp.status_code, 200)
        unassoc_after = self.client.get("/api/v1/firefly-sync/backlog").json()
        self.assertEqual(unassoc_after["total_unassociated"], 2)
        self.assertEqual(unassoc_after["linked_count"], 0)

    def test_link_omits_null_category_and_formats_firefly_http_errors(self):
        with Session(self.engine) as session:
            uncat_product = Product(
                name="Sapone Mani",
                sale_mode="packaged",
                pack_count=1,
                default_unit="pcs",
                firefly_category_name=None,
            )
            session.add(uncat_product)
            session.flush()
            uncat_pid = uncat_product.id
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=901,
                        firefly_transaction_id=90,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 22),
                        amount_cents=199,
                        description="Sapone Liquid",
                        normalized_description="sapone liquid",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Personal Care",
                        tags_json="[]",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=902,
                        firefly_transaction_id=91,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 22),
                        amount_cents=199,
                        description="Sapone Liquid",
                        normalized_description="sapone liquid",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Personal Care",
                        tags_json="[]",
                    ),
                ]
            )
            session.commit()

        captured_puts = []

        async def mock_get_tx(tx_id):
            if tx_id == 90:
                return {
                    "id": str(tx_id),
                    "attributes": {
                        "group_title": None,
                        "transactions": [
                            {
                                "transaction_journal_id": "901",
                                "description": "Sapone Liquid",
                                "destination_name": "Conad",
                                "date": "2026-11-22T12:00:00+00:00",
                            },
                            {
                                "transaction_journal_id": "999",
                                "description": "Altro",
                            },
                        ],
                    },
                }
            return {
                "id": str(tx_id),
                "attributes": {
                    "transactions": [{"transaction_journal_id": "902", "description": "Sapone Liquid"}]
                },
            }

        async def mock_put_tx(tx_id, payload):
            if tx_id == 91:
                req = httpx2.Request("PUT", f"http://firefly/api/v1/transactions/{tx_id}")
                resp = httpx2.Response(
                    422,
                    request=req,
                    json={
                        "message": "The given data was invalid.",
                        "errors": {"transactions.0.description": ["Too long."]},
                    },
                )
                raise httpx2.HTTPStatusError("422", request=req, response=resp)
            captured_puts.append((tx_id, payload))
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            link_resp = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": uncat_pid, "transaction_journal_ids": [901, 902]},
            )
            self.assertEqual(link_resp.status_code, 202)
            body = self._wait_for_job(link_resp.json()["id"])

        self.assertEqual(body["status"], "completed_with_errors")
        self.assertEqual(body["total_splits"], 2)
        self.assertEqual(body["processed_splits"], 2)
        self.assertEqual(body["linked_splits"], 1)
        self.assertEqual(body["failed_count"], 1)
        self.assertEqual(len(body["failed_transactions"]), 1)
        self.assertEqual(body["failed_transactions"][0]["firefly_transaction_id"], 91)
        self.assertIn("HTTP 422", body["failed_transactions"][0]["error"])
        self.assertIn("transactions.0.description: Too long.", body["failed_transactions"][0]["error"])
        # Null category_name omitted cleanly from PUT payload, and fallback group_title synthesized for multi-split
        self.assertNotIn("category_name", captured_puts[0][1]["transactions"][0])
        self.assertEqual(captured_puts[0][1]["group_title"], "Conad - 2026-11-22")

    def test_link_job_records_malformed_transaction_response_without_aborting_other_groups(self):
        with Session(self.engine) as session:
            for jid, gid in [(1234, 900), (1235, 901)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=gid,
                    tx_date=date(2021, 1, 3), amount_cents=500,
                    description=f"Item {jid}", normalized_description=f"item {jid}",
                    firefly_expense_account_id=20,
                ))
            session.commit()

        def handler(req):
            if req.method == "GET" and req.url.path == "/api/v1/transactions/900":
                return httpx2.Response(200, json={"data": None})
            self.assertEqual(req.url.path, "/api/v1/transactions/901")
            self.assertIn(req.method, ("GET", "PUT"))
            return httpx2.Response(200, json={"data": self.group(901, (1235, "withdrawal", 1, 20))})

        remote = self.use_firefly_transport(handler)
        self.enterContext(patch("app.services.firefly_sync_jobs.firefly_client", remote))
        response = self.client.post(
            "/api/v1/firefly-sync/backlog/link",
            json={"product_id": self.product_id, "transaction_journal_ids": [1234, 1235]},
        )
        self.assertEqual(response.status_code, 202, response.text)
        job = self._wait_for_job(response.json()["id"])
        self.assertEqual(
            (job["status"], job["processed_transactions"], job["updated_transactions"], job["failed_count"]),
            ("completed_with_errors", 2, 1, 1),
        )
        self.assertIsNone(job["error_message"])
        self.assertEqual(len(job["failed_transactions"]), 1)
        failure = job["failed_transactions"][0]
        self.assertEqual(failure["firefly_transaction_id"], 900)
        self.assertIn("invalid transaction group", failure["error"])
        with Session(self.engine) as session:
            self.assertEqual(
                dict(session.exec(select(FireflySyncedSplit.transaction_journal_id,
                                         FireflySyncedSplit.linked_product_id)).all()),
                {1234: None, 1235: self.product_id},
            )
            self.assertEqual(session.exec(select(PriceRecord.transaction_journal_id)).all(), [1235])

    def test_async_job_conflict_dismiss_sse_stream_and_startup_recovery(self):
        from app.services.firefly_sync_jobs import mark_interrupted_sync_jobs_failed

        with Session(self.engine) as session:
            stale = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Mele Rosse Bio",
                status="running",
                total_transactions=10,
                processed_transactions=3,
            )
            session.add(stale)
            session.add(
                FireflySyncedSplit(
                    transaction_journal_id=950,
                    firefly_transaction_id=95,
                    tx_type="withdrawal",
                    tx_date=date(2026, 11, 22),
                    amount_cents=120,
                    description="Mele Rosse Bio 600g",
                    normalized_description="mele rosse bio 600g",
                    firefly_expense_account_id=20,
                    firefly_expense_account_name="Conad",
                    firefly_category_name="Groceries",
                    tags_json="[]",
                )
            )
            session.commit()
            stale_id = stale.id

        # Startup recovery clears stale running jobs
        recovered = mark_interrupted_sync_jobs_failed(self.engine)
        self.assertEqual(recovered, 1)
        stale_resp = self.client.get(f"/api/v1/firefly-sync/jobs/{stale_id}")
        self.assertEqual(stale_resp.status_code, 200)
        self.assertEqual(stale_resp.json()["status"], "failed")
        self.assertIn("Interrupted", stale_resp.json()["error_message"])

        # Dismiss finished stale job
        dismiss_stale = self.client.post(f"/api/v1/firefly-sync/jobs/{stale_id}/dismiss")
        self.assertEqual(dismiss_stale.status_code, 200)
        self.assertEqual(self.client.get("/api/v1/firefly-sync/jobs").json(), [])

        # Deterministic gate keeps job running during conflict/dismiss/delete 409 checks
        import asyncio
        release_gate = threading.Event()

        async def gated_get_tx(tx_id):
            while not release_gate.is_set():
                await asyncio.sleep(0.005)
            return {
                "id": str(tx_id),
                "attributes": {
                    "transactions": [{"transaction_journal_id": "950", "description": "Mele Rosse Bio 600g"}]
                },
            }

        async def ok_put_tx(tx_id, payload):
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=gated_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=ok_put_tx),
        ):
            r1 = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": self.product_id, "transaction_journal_ids": [950]},
            )
            self.assertEqual(r1.status_code, 202)
            active_job_id = r1.json()["id"]

            # Duplicate link with a different split/alias must return 409 and NOT overwrite existing alias
            other_prod = Product(name="Other Product", sale_mode="packaged", pack_count=1, default_unit="pcs")
            with Session(self.engine) as session:
                session.add(other_prod)
                session.flush()
                other_pid = other_prod.id
                session.add(
                    FireflySyncedSplit(
                        transaction_journal_id=951,
                        firefly_transaction_id=95,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 22),
                        amount_cents=120,
                        description="Mela Conf",
                        normalized_description="mela conf",
                        tags_json="[]",
                    )
                )
                session.add(
                    ItemFireflyAlias(
                        product_id=other_pid,
                        raw_description="Mela Conf",
                        normalized_description="mela conf",
                    )
                )
                session.commit()

            r2 = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": self.product_id, "transaction_journal_ids": [951]},
            )
            self.assertEqual(r2.status_code, 409)
            with Session(self.engine) as session:
                preserved_alias = session.exec(
                    select(ItemFireflyAlias).where(ItemFireflyAlias.normalized_description == "mela conf")
                ).first()
                self.assertIsNotNone(preserved_alias)
                self.assertEqual(preserved_alias.product_id, other_pid)

            dismiss_active = self.client.post(f"/api/v1/firefly-sync/jobs/{active_job_id}/dismiss")
            self.assertEqual(dismiss_active.status_code, 409)

            del_active = self.client.delete(f"/api/v1/products/{self.product_id}")
            self.assertEqual(del_active.status_code, 409)

            timer = threading.Timer(0.04, release_gate.set)
            timer.start()
            sse_lines = []
            try:
                with self.client.stream("GET", "/api/v1/firefly-sync/jobs/stream") as stream_resp:
                    self.assertEqual(stream_resp.status_code, 200)
                    self.assertIn("text/event-stream", stream_resp.headers.get("content-type", ""))
                    self.assertEqual(stream_resp.headers.get("x-accel-buffering"), "no")
                    for line in stream_resp.iter_lines():
                        if line:
                            sse_lines.append(line)
            finally:
                release_gate.set()
                timer.cancel()

            data_events = [
                json.loads(line[6:]) for line in sse_lines if line.startswith("data: ")
            ]
            self.assertGreaterEqual(len(data_events), 1)
            final_jobs = data_events[-1]
            self.assertEqual(final_jobs[0]["id"], active_job_id)
            self.assertEqual(final_jobs[0]["status"], "completed")

    def test_incremental_sync_backlog_filters_and_pushed_receipt_propagation(self):
        # Seed full sync state + uncategorized & alias-hinted splits + pushed receipt
        with Session(self.engine) as session:
            session.add(
                FireflySyncState(
                    id=1,
                    last_full_sync_at=datetime(2026, 11, 20, tzinfo=timezone.utc),
                    last_incremental_sync_at=datetime(2026, 11, 20, tzinfo=timezone.utc),
                    high_watermark_date=date(2026, 11, 20),
                )
            )
            session.add(
                ItemFireflyAlias(
                    product_id=self.product_id,
                    raw_description="Mela Rossa Biologica",
                    normalized_description="mela rossa biologica",
                )
            )
            session.add(
                FireflySyncedSplit(
                    transaction_journal_id=961,
                    firefly_transaction_id=96,
                    tx_date=date(2026, 11, 21),
                    amount_cents=300,
                    description="Mela Rossa Biologica",
                    normalized_description="mela rossa biologica",
                    firefly_category_name=None,
                    tags_json="[]",
                )
            )
            session.commit()

        captured_sync_starts = []

        async def mock_all_txs(tx_type="withdrawal", start=None, end=None, max_pages=200):
            captured_sync_starts.append(start)
            return [
                {
                    "id": "97",
                    "attributes": {
                        "transactions": [
                            {
                                "transaction_journal_id": "971",
                                "type": "withdrawal",
                                "date": "2026-11-22T10:00:00+00:00",
                                "amount": "1.99",
                                "description": "Acqua Naturale 1.5L",
                                "category_name": "Beverages",
                                "tags": [],
                            }
                        ]
                    },
                }
            ]

        with patch(
            "app.api.v1.firefly_sync.firefly_client.get_all_transactions",
            side_effect=mock_all_txs,
        ):
            inc_resp = self.client.post("/api/v1/firefly-sync/transactions?mode=incremental")
        self.assertEqual(inc_resp.status_code, 200)
        self.assertEqual(inc_resp.json()["status"], "synced")
        self.assertEqual(captured_sync_starts, ["2026-11-13"])  # high_watermark - 7 days

        # Verify __uncategorized__, search, and alias hint suggestion
        uncat = self.client.get("/api/v1/firefly-sync/backlog?category=__uncategorized__").json()
        self.assertEqual(len(uncat["groups"]), 1)
        self.assertEqual(uncat["groups"][0]["suggested_product_id"], self.product_id)

        searched = self.client.get("/api/v1/firefly-sync/backlog?search=acqua").json()
        self.assertEqual(len(searched["groups"]), 1)
        self.assertEqual(searched["groups"][0]["sample_description"], "Acqua Naturale 1.5L")

        # Verify ignore_backlog clears linked_product_id and excludes from affected_firefly_count
        with Session(self.engine) as session:
            split = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 961)
            ).first()
            split.linked_product_id = self.product_id
            session.add(split)
            session.commit()
        self.assertEqual(self.client.get(f"/api/v1/products/{self.product_id}").json()["affected_firefly_count"], 1)

        self.client.post(
            "/api/v1/firefly-sync/backlog/ignore",
            json={"transaction_journal_ids": [961], "ignored": True},
        )
        self.assertEqual(self.client.get(f"/api/v1/products/{self.product_id}").json()["affected_firefly_count"], 0)

    def test_list_jobs_auto_expires_old_completed_banners_but_preserves_history_and_errors(self):
        now = datetime.now(timezone.utc)
        with Session(self.engine) as session:
            recent_completed = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Recent Completed",
                status="completed",
                created_at=now - timedelta(seconds=90),
                finished_at=now - timedelta(seconds=60),
            )
            expired_completed = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Expired Completed",
                status="completed",
                created_at=now - timedelta(seconds=400),
                finished_at=now - timedelta(seconds=360),
            )
            expired_no_finished_at = FireflySyncJob(
                job_type="product_propagate",
                product_id=self.product_id,
                product_name="Expired Fallback",
                status="completed",
                created_at=now - timedelta(seconds=360),
                finished_at=None,
            )
            old_failed = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Old Failed",
                status="failed",
                error_message="Connection refused",
                created_at=now - timedelta(hours=2),
                finished_at=now - timedelta(hours=2),
            )
            old_partial = FireflySyncJob(
                job_type="product_propagate",
                product_id=self.product_id,
                product_name="Old Partial",
                status="completed_with_errors",
                failed_count=1,
                created_at=now - timedelta(hours=2),
                finished_at=now - timedelta(hours=2),
            )
            active_running = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Active Running",
                status="running",
                created_at=now - timedelta(hours=1),
            )
            session.add_all([
                recent_completed,
                expired_completed,
                expired_no_finished_at,
                old_failed,
                old_partial,
                active_running,
            ])
            session.commit()
            expected_visible_ids = {
                recent_completed.id,
                old_failed.id,
                old_partial.id,
                active_running.id,
            }
            all_ids = {
                recent_completed.id,
                expired_completed.id,
                expired_no_finished_at.id,
                old_failed.id,
                old_partial.id,
                active_running.id,
            }

        visible_resp = self.client.get("/api/v1/firefly-sync/jobs")
        self.assertEqual(visible_resp.status_code, 200)
        visible_ids = {j["id"] for j in visible_resp.json()}
        self.assertEqual(visible_ids, expected_visible_ids)

        history_resp = self.client.get("/api/v1/firefly-sync/jobs?include_dismissed=true&limit=50")
        self.assertEqual(history_resp.status_code, 200)
        history_ids = {j["id"] for j in history_resp.json()}
        self.assertEqual(history_ids, all_ids)

    def test_dismiss_all_jobs_clears_finished_only_and_keeps_active_jobs(self):
        now = datetime.now(timezone.utc)
        already_dismissed_at = now - timedelta(minutes=1)
        with Session(self.engine) as session:
            running_job = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Running Job",
                status="running",
                created_at=now - timedelta(seconds=10),
            )
            queued_job = FireflySyncJob(
                job_type="product_propagate",
                product_id=self.product_id,
                product_name="Queued Job",
                status="queued",
                created_at=now - timedelta(seconds=5),
            )
            recent_done = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Recent Done",
                status="completed",
                created_at=now - timedelta(seconds=40),
                finished_at=now - timedelta(seconds=30),
            )
            failed_job = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Failed Job",
                status="failed",
                error_message="Boom",
                created_at=now - timedelta(minutes=10),
                finished_at=now - timedelta(minutes=10),
            )
            already_dismissed = FireflySyncJob(
                job_type="backlog_link",
                product_id=self.product_id,
                product_name="Already Dismissed",
                status="completed",
                created_at=now - timedelta(seconds=50),
                finished_at=now - timedelta(seconds=45),
                dismissed_at=already_dismissed_at,
            )
            session.add_all([running_job, queued_job, recent_done, failed_job, already_dismissed])
            session.commit()
            active_ids = {running_job.id, queued_job.id}
            already_dismissed_id = already_dismissed.id

        resp = self.client.post("/api/v1/firefly-sync/jobs/dismiss-all")
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["dismissed_count"], 2)

        visible_after = self.client.get("/api/v1/firefly-sync/jobs")
        self.assertEqual(visible_after.status_code, 200)
        self.assertEqual({j["id"] for j in visible_after.json()}, active_ids)

        history_after = self.client.get("/api/v1/firefly-sync/jobs?include_dismissed=true&limit=50")
        self.assertEqual(history_after.status_code, 200)
        self.assertEqual(len(history_after.json()), 5)

        with Session(self.engine) as session:
            preserved = session.get(FireflySyncJob, already_dismissed_id)
            self.assertIsNotNone(preserved)
            self.assertEqual(
                preserved.dismissed_at.replace(tzinfo=timezone.utc),
                already_dismissed_at,
            )

    def test_price_record_nullable_quantity_and_scoped_alias_uniqueness(self):
        from sqlalchemy.exc import IntegrityError

        with Session(self.engine) as session:
            pr = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 25),
                regular_price=2.50,
                paid_price=2.50,
                quantity=None,
                unit="kg",
                source_type="firefly_sync",
                verification_status="missing",
            )
            session.add(pr)

            a1 = ItemFireflyAlias(
                product_id=self.product_id,
                raw_description="Banane Bio",
                normalized_description="banane bio",
                firefly_account_id=20,
                scope_key="store:20",
            )
            a2 = ItemFireflyAlias(
                product_id=self.product_id,
                raw_description="Banane Bio",
                normalized_description="banane bio",
                firefly_account_id=21,
                scope_key="store:21",
            )
            session.add_all([a1, a2])
            session.commit()
            session.refresh(pr)
            self.assertIsNone(pr.quantity)
            self.assertEqual(pr.verification_status, "missing")

            dup = ItemFireflyAlias(
                product_id=self.product_id,
                raw_description="Banane Bio",
                normalized_description="banane bio",
                firefly_account_id=20,
                scope_key="store:20",
            )
            session.add(dup)
            with self.assertRaises(IntegrityError):
                session.commit()
            session.rollback()

    def test_loose_weight_backlog_link_starts_missing_and_patch_price_verifies_locally(self):
        with Session(self.engine) as session:
            bananas = Product(
                name="Banane Bio",
                sale_mode="loose_weight",
                pack_count=1,
                unit_size=1.0,
                default_unit="kg",
                package_size=1.0,
                firefly_category_id=1,
                firefly_category_name="Groceries",
            )
            session.add(bananas)
            session.commit()
            session.refresh(bananas)
            session.add(ProductTagLink(product_id=bananas.id, tag_id=self.tag_ids["Bio"]))
            session.add(
                FireflySyncedSplit(
                    transaction_journal_id=8801,
                    firefly_transaction_id=880,
                    tx_type="withdrawal",
                    tx_date=date(2026, 11, 24),
                    amount_cents=240,
                    description="Banane Bio",
                    normalized_description="banane bio",
                    firefly_expense_account_id=20,
                    firefly_expense_account_name="Lidl",
                    firefly_category_name="Groceries",
                    tags_json="[]",
                )
            )
            session.commit()
            bananas_id = bananas.id

        async def mock_get_tx(tx_id):
            return {
                "id": str(tx_id),
                "attributes": {
                    "group_title": "Lidl",
                    "transactions": [
                        {
                            "transaction_journal_id": "8801",
                            "description": "Banane Bio",
                            "category_name": "Groceries",
                            "tags": [],
                        }
                    ],
                },
            }

        async def mock_put_tx(tx_id, payload):
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
            patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Lidl"})),
        ):
            link_resp = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": bananas_id, "transaction_journal_ids": [8801]},
            )
            self.assertEqual(link_resp.status_code, 202)
            self._wait_for_job(link_resp.json()["id"])

            with Session(self.engine) as session:
                pr = session.exec(
                    select(PriceRecord).where(PriceRecord.transaction_journal_id == 8801)
                ).first()
                self.assertIsNotNone(pr)
                self.assertIsNone(pr.quantity)
                self.assertIsNone(pr.normalized_unit_price)
                self.assertIsNone(pr.normalized_regular_price)
                self.assertEqual(pr.verification_status, "missing")
                pr_id = pr.id

            # Analytics and history must not fabricate a 2.40 €/kg unit price while missing
            analytics_before = self.client.get(
                f"/api/v1/analytics/tags?tag_ids={self.tag_ids['Bio']}"
            ).json()
            banana_row = next(i for i in analytics_before["items"] if i["product_id"] == bananas_id)
            self.assertEqual(banana_row["total_spend"], 2.40)
            self.assertEqual(banana_row["purchase_count"], 1)
            self.assertIsNone(banana_row["median_unit_price"])

            history_before = self.client.get(f"/api/v1/prices/history/{bananas_id}").json()
            self.assertIsNone(history_before["analysis"]["normalized_current_price"])
            self.assertIsNone(history_before["analysis"]["normalized_baseline_regular_price"])

            # Cannot verify without a quantity
            bad_verify = self.client.patch(
                f"/api/v1/prices/{pr_id}",
                json={"confirm_verified": True},
            )
            self.assertEqual(bad_verify.status_code, 422)

            # Enrich locally with 800g on discount (regular_price 3.00) -> 3.00 €/kg paid, 3.75 €/kg regular
            with patch("app.api.v1.prices.firefly_client.update_transaction", side_effect=AssertionError("Must not call Firefly")) as _:
                patch_resp = self.client.patch(
                    f"/api/v1/prices/{pr_id}",
                    json={
                        "quantity": 800.0,
                        "unit": "g",
                        "is_discount": True,
                        "regular_price": 3.00,
                        "confirm_verified": True,
                    },
                )
            self.assertEqual(patch_resp.status_code, 200)
            updated = patch_resp.json()
            self.assertEqual(updated["quantity"], 800.0)
            self.assertEqual(updated["unit"], "g")
            self.assertTrue(updated["is_discount"])
            self.assertEqual(updated["regular_price"], 3.00)
            self.assertEqual(updated["normalized_unit_price"], 3.0)
            self.assertEqual(updated["normalized_regular_price"], 3.75)
            self.assertEqual(updated["verification_status"], "verified")

            # Same-product sync/upsert preserves verified edits; different-product re-link resets
            from app.services.firefly_sync_jobs import _upsert_price_record_for_split_values

            with Session(self.engine) as session:
                split = session.exec(
                    select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 8801)
                ).first()
                _upsert_price_record_for_split_values(
                    session,
                    product_id=bananas_id,
                    default_unit="kg",
                    package_size=1.0,
                    sale_mode="loose_weight",
                    split=split,
                )
                session.commit()
                preserved = session.get(PriceRecord, pr_id)
                self.assertEqual(preserved.quantity, 800.0)
                self.assertEqual(preserved.unit, "g")
                self.assertTrue(preserved.is_discount)
                self.assertEqual(preserved.regular_price, 3.00)
                self.assertEqual(preserved.verification_status, "verified")

    def test_patch_price_one_click_confirms_needs_review_record(self):
        with Session(self.engine) as session:
            pr = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 18),
                regular_price=2.40,
                paid_price=2.40,
                quantity=1.0,
                unit="g",
                package_size=600.0,
                normalized_unit_price=4.0,
                normalized_regular_price=4.0,
                source_type="firefly_sync",
                verification_status="needs_review",
            )
            session.add(pr)
            session.commit()
            session.refresh(pr)
            pr_id = pr.id

        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            resp = self.client.patch(
                f"/api/v1/prices/{pr_id}",
                json={"confirm_verified": True},
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["verification_status"], "verified")
        self.assertEqual(resp.json()["quantity"], 1.0)
        self.assertEqual(resp.json()["normalized_unit_price"], 4.0)

    def test_scoped_alias_hints_chain_store_precedence_and_backlog_filters(self):
        from app.models.company import AccountMetadata, AccountRole, Company

        with Session(self.engine) as session:
            lidl_chain = Company(name="Lidl")
            famila_chain = Company(name="Famila")
            session.add_all([lidl_chain, famila_chain])
            session.commit()
            session.refresh(lidl_chain)
            session.refresh(famila_chain)

            session.add_all(
                [
                    AccountMetadata(firefly_account_id=101, role=AccountRole.CHAIN, company_id=lidl_chain.id),
                    AccountMetadata(firefly_account_id=102, role=AccountRole.CHAIN, company_id=lidl_chain.id),
                    AccountMetadata(firefly_account_id=103, role=AccountRole.CHAIN, company_id=famila_chain.id),
                ]
            )
            p_lidl = Product(name="Banane Bio Alce Nero", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            p_lidl_branch = Product(name="Banane Bio Branch Override", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            p_famila = Product(name="Banane Bio Almaverde", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            session.add_all([p_lidl, p_lidl_branch, p_famila])
            session.commit()
            for obj in (p_lidl, p_lidl_branch, p_famila):
                session.refresh(obj)

            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=9101,
                        firefly_transaction_id=910,
                        tx_date=date(2026, 11, 20),
                        amount_cents=220,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=101,
                        firefly_expense_account_name="Lidl Hotel dei Pini",
                        firefly_category_name="Groceries",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9102,
                        firefly_transaction_id=911,
                        tx_date=date(2026, 11, 21),
                        amount_cents=230,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=102,
                        firefly_expense_account_name="Lidl via Cilestri",
                        firefly_category_name="Groceries",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9103,
                        firefly_transaction_id=912,
                        tx_date=date(2026, 11, 22),
                        amount_cents=260,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=103,
                        firefly_expense_account_name="Famila h24",
                        firefly_category_name="Groceries",
                    ),
                ]
            )
            session.commit()
            lidl_id, famila_id = lidl_chain.id, famila_chain.id
            p_lidl_id, p_branch_id, p_famila_id = p_lidl.id, p_lidl_branch.id, p_famila.id

        async def mock_get_tx(tx_id):
            jid_map = {910: "9101", 911: "9102", 912: "9103"}
            return {
                "id": str(tx_id),
                "attributes": {
                    "group_title": "Store",
                    "transactions": [{"transaction_journal_id": jid_map[tx_id], "description": "Banane Bio"}],
                },
            }

        async def mock_put_tx(tx_id, payload):
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            # Link Lidl branch 101 at chain scope -> sets chain:lidl_id
            r1 = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": p_lidl_id, "transaction_journal_ids": [9101], "alias_scope": "chain"},
            )
            self.assertEqual(r1.status_code, 202)
            self._wait_for_job(r1.json()["id"])

            # Link Famila branch 103 at chain scope -> sets chain:famila_id without touching Lidl
            r2 = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": p_famila_id, "transaction_journal_ids": [9103], "alias_scope": "chain"},
            )
            self.assertEqual(r2.status_code, 202)
            self._wait_for_job(r2.json()["id"])

        # Now add two new unassociated splits for Lidl branch 101 & branch 102 and Famila 103
        with Session(self.engine) as session:
            session.add(
                ItemFireflyAlias(
                    product_id=p_branch_id,
                    raw_description="Banane Bio",
                    normalized_description="banane bio",
                    firefly_account_id=101,
                    scope_key="store:101",
                )
            )
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=9104,
                        firefly_transaction_id=913,
                        tx_date=date(2026, 11, 25),
                        amount_cents=210,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=101,
                        firefly_expense_account_name="Lidl Hotel dei Pini",
                        firefly_category_name="Groceries",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9105,
                        firefly_transaction_id=914,
                        tx_date=date(2026, 11, 26),
                        amount_cents=250,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=103,
                        firefly_expense_account_name="Famila h24",
                        firefly_category_name="Groceries",
                    ),
                ]
            )
            session.commit()

        # Filter backlog by Lidl branch 101 -> store override beats chain alias
        b_store101 = self.client.get("/api/v1/firefly-sync/backlog?account_id=101").json()
        self.assertEqual(len(b_store101["groups"]), 1)
        self.assertEqual(b_store101["groups"][0]["suggested_product_id"], p_branch_id)
        self.assertEqual(b_store101["groups"][0]["journal_ids"], [9104])

        # Filter backlog by Lidl chain -> includes unassociated 9102 + 9104 and exposes available_chains/stores
        b_lidl = self.client.get(f"/api/v1/firefly-sync/backlog?company_id={lidl_id}").json()
        self.assertEqual(set(b_lidl["groups"][0]["journal_ids"]), {9102, 9104})
        self.assertGreaterEqual(len(b_lidl["available_chains"]), 2)
        self.assertGreaterEqual(b_lidl["needs_attention_count"], 2)

        # Filter backlog by Famila chain -> suggests p_famila_id
        b_famila = self.client.get(f"/api/v1/firefly-sync/backlog?company_id={famila_id}").json()
        self.assertEqual(b_famila["groups"][0]["suggested_product_id"], p_famila_id)

    def test_backlog_attention_queue_lists_and_filters_missing_and_needs_review(self):
        with Session(self.engine) as session:
            bananas = Product(name="Banane Bio", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            session.add(bananas)
            session.commit()
            session.refresh(bananas)
            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=9201,
                        firefly_transaction_id=920,
                        tx_date=date(2026, 11, 20),
                        amount_cents=240,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=201,
                        firefly_expense_account_name="Lidl",
                        firefly_category_name="Groceries",
                        linked_product_id=bananas.id,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9202,
                        firefly_transaction_id=921,
                        tx_date=date(2026, 11, 21),
                        amount_cents=310,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=202,
                        firefly_expense_account_name="Famila",
                        firefly_category_name="Groceries",
                        linked_product_id=bananas.id,
                    ),
                ]
            )
            session.add_all(
                [
                    PriceRecord(
                        product_id=bananas.id,
                        firefly_account_id=201,
                        recorded_date=date(2026, 11, 20),
                        regular_price=2.40,
                        paid_price=2.40,
                        quantity=1.0,
                        unit="kg",
                        normalized_unit_price=2.40,
                        firefly_transaction_id=920,
                        transaction_journal_id=9201,
                        source_type="firefly_sync",
                        verification_status="needs_review",
                    ),
                    PriceRecord(
                        product_id=bananas.id,
                        firefly_account_id=202,
                        recorded_date=date(2026, 11, 21),
                        regular_price=3.10,
                        paid_price=3.10,
                        quantity=None,
                        unit="kg",
                        normalized_unit_price=None,
                        firefly_transaction_id=921,
                        transaction_journal_id=9202,
                        source_type="firefly_sync",
                        verification_status="missing",
                    ),
                ]
            )
            session.commit()

        res = self.client.get("/api/v1/firefly-sync/backlog/attention")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["missing_count"], 1)
        self.assertEqual(body["needs_review_count"], 1)
        self.assertEqual(len(body["items"]), 2)
        # missing items appear first
        self.assertEqual(body["items"][0]["verification_status"], "missing")
        self.assertEqual(body["items"][0]["store_name"], "Famila")
        self.assertEqual(body["items"][1]["verification_status"], "needs_review")

        filtered = self.client.get("/api/v1/firefly-sync/backlog/attention?account_id=201").json()
        self.assertEqual(len(filtered["items"]), 1)
        self.assertEqual(filtered["items"][0]["transaction_journal_id"], 9201)

    def test_backlog_splits_drilldown_returns_chains_unchained_stores_and_price_records(self):
        from app.models.company import AccountMetadata, AccountRole, Company

        with Session(self.engine) as session:
            lidl = Company(name="Lidl")
            session.add(lidl)
            session.commit()
            session.refresh(lidl)

            session.add_all(
                [
                    AccountMetadata(firefly_account_id=301, role=AccountRole.CHAIN, company_id=lidl.id),
                    AccountMetadata(firefly_account_id=302, role=AccountRole.CHAIN, company_id=lidl.id),
                    AccountMetadata(firefly_account_id=303, role=AccountRole.LOCAL_BUSINESS, company_id=None),
                ]
            )
            p_lidl = Product(name="Banane Bio Lidl", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            p_lidl_branch = Product(name="Banane Bio Cilestri", sale_mode="loose_weight", default_unit="kg", firefly_category_name="Groceries")
            session.add_all([p_lidl, p_lidl_branch])
            session.commit()
            session.refresh(p_lidl)
            session.refresh(p_lidl_branch)

            session.add_all(
                [
                    ItemFireflyAlias(
                        product_id=p_lidl.id,
                        raw_description="Banane Bio",
                        normalized_description="banane bio",
                        company_id=lidl.id,
                        scope_key=f"chain:{lidl.id}",
                    ),
                    ItemFireflyAlias(
                        product_id=p_lidl_branch.id,
                        raw_description="Banane Bio",
                        normalized_description="banane bio",
                        company_id=lidl.id,
                        firefly_account_id=302,
                        scope_key="store:302",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9301,
                        firefly_transaction_id=930,
                        tx_date=date(2026, 11, 20),
                        amount_cents=220,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=301,
                        firefly_expense_account_name="Lidl Hotel dei Pini",
                        firefly_category_name="Groceries",
                        tags_json='["Bio"]',
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9302,
                        firefly_transaction_id=931,
                        tx_date=date(2026, 11, 21),
                        amount_cents=250,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=302,
                        firefly_expense_account_name="Lidl via Cilestri",
                        firefly_category_name="Groceries",
                        tags_json='["Bio"]',
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9303,
                        firefly_transaction_id=932,
                        tx_date=date(2026, 11, 22),
                        amount_cents=300,
                        description="Banane Bio",
                        normalized_description="banane bio",
                        firefly_expense_account_id=303,
                        firefly_expense_account_name="Fruttivendolo Mario",
                        firefly_category_name="Groceries",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9304,
                        firefly_transaction_id=933,
                        tx_date=date(2026, 11, 23),
                        amount_cents=280,
                        description="Banane Bio Lidl",
                        normalized_description="banane bio lidl",
                        firefly_expense_account_id=301,
                        firefly_expense_account_name="Lidl Hotel dei Pini",
                        firefly_category_name="Groceries",
                        linked_product_id=p_lidl.id,
                    ),
                    PriceRecord(
                        product_id=p_lidl.id,
                        firefly_account_id=301,
                        recorded_date=date(2026, 11, 23),
                        regular_price=2.80,
                        paid_price=2.80,
                        quantity=0.9,
                        unit="kg",
                        package_size=1.0,
                        normalized_unit_price=3.111,
                        firefly_transaction_id=933,
                        transaction_journal_id=9304,
                        source_type="firefly_sync",
                        verification_status="verified",
                    ),
                ]
            )
            session.commit()
            lidl_id, p_lidl_id, p_branch_id = lidl.id, p_lidl.id, p_lidl_branch.id

        res = self.client.get(
            "/api/v1/firefly-sync/backlog/splits?normalized_description=banane%20bio&category_name=Groceries&status=unassociated"
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["occurrence_count"], 3)
        self.assertEqual(len(body["chains"]), 1)
        self.assertEqual(len(body["unchained_stores"]), 1)

        chain = body["chains"][0]
        self.assertEqual(chain["company_id"], lidl_id)
        self.assertEqual(chain["suggested_product_id"], p_lidl_id)
        self.assertEqual(chain["suggested_scope"], "chain")
        self.assertEqual(set(chain["journal_ids"]), {9301, 9302})

        stores_by_id = {s["firefly_account_id"]: s for s in chain["stores"]}
        self.assertEqual(stores_by_id[301]["suggested_product_id"], p_lidl_id)
        self.assertEqual(stores_by_id[301]["suggested_scope"], "chain")
        self.assertEqual(stores_by_id[302]["suggested_product_id"], p_branch_id)
        self.assertEqual(stores_by_id[302]["suggested_scope"], "store")

        unchained = body["unchained_stores"][0]
        self.assertEqual(unchained["firefly_account_id"], 303)
        self.assertEqual(unchained["store_name"], "Fruttivendolo Mario")
        self.assertEqual(unchained["journal_ids"], [9303])

        # Linked drill-down includes attached PriceRecord summary
        linked_res = self.client.get(
            f"/api/v1/firefly-sync/backlog/splits?normalized_description=banane%20bio%20lidl&category_name=Groceries&status=linked&linked_product_id={p_lidl_id}"
        )
        self.assertEqual(linked_res.status_code, 200)
        linked_split = linked_res.json()["chains"][0]["stores"][0]["splits"][0]
        self.assertEqual(linked_split["transaction_journal_id"], 9304)
        self.assertIsNotNone(linked_split["price_record"])
        self.assertEqual(linked_split["price_record"]["quantity"], 0.9)
        self.assertEqual(linked_split["price_record"]["verification_status"], "verified")
        self.assertEqual(linked_split["price_record"]["package_size"], 1.0)

    def test_relink_to_different_product_resets_verified_price_and_patch_edge_cases(self):
        from app.services.firefly_sync_jobs import _upsert_price_record_for_split_values

        with Session(self.engine) as session:
            diesel = Product(
                name="Diesel Standard",
                sale_mode="loose_weight",
                default_unit="l",
                package_size=1.0,
            )
            session.add(diesel)
            session.commit()
            session.refresh(diesel)
            diesel_id = diesel.id

            split = FireflySyncedSplit(
                transaction_journal_id=9401,
                firefly_transaction_id=940,
                tx_type="withdrawal",
                tx_date=date(2026, 11, 20),
                amount_cents=120,
                description="Spaghetti 500g",
                normalized_description="spaghetti 500g",
                firefly_expense_account_id=20,
                firefly_expense_account_name="Conad",
            )
            pr = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 20),
                regular_price=1.80,
                paid_price=1.20,
                is_discount=True,
                quantity=1.0,
                unit="g",
                package_size=500.0,
                normalized_unit_price=2.4,
                normalized_regular_price=3.6,
                firefly_transaction_id=940,
                transaction_journal_id=9401,
                source_type="firefly_sync",
                verification_status="verified",
            )
            session.add_all([split, pr])
            session.commit()
            session.refresh(pr)
            pr_id = pr.id

        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            # 404 on unknown ID
            self.assertEqual(self.client.patch("/api/v1/prices/999999", json={"quantity": 1.0}).status_code, 404)
            # Reject explicit null field
            self.assertEqual(self.client.patch(f"/api/v1/prices/{pr_id}", json={"quantity": None}).status_code, 422)

            # Turning off discount resets regular_price = paid_price; changing unit resets package_size=1.0
            res = self.client.patch(
                f"/api/v1/prices/{pr_id}",
                json={"quantity": 0.5, "unit": "kg", "is_discount": False},
            )
            self.assertEqual(res.status_code, 200)
            updated = res.json()
            self.assertFalse(updated["is_discount"])
            self.assertEqual(updated["regular_price"], 1.20)
            self.assertEqual(updated["package_size"], 1.0)
            self.assertEqual(updated["normalized_unit_price"], 2.4)

        # Re-linking to a different (loose_weight) product resets verification_status to missing
        with Session(self.engine) as session:
            split = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 9401)
            ).first()
            _upsert_price_record_for_split_values(
                session,
                product_id=diesel_id,
                default_unit="l",
                package_size=1.0,
                sale_mode="loose_weight",
                split=split,
            )
            session.commit()
            reset_pr = session.get(PriceRecord, pr_id)
            self.assertEqual(reset_pr.product_id, diesel_id)
            self.assertIsNone(reset_pr.quantity)
            self.assertIsNone(reset_pr.normalized_unit_price)
            self.assertFalse(reset_pr.is_discount)
            self.assertEqual(reset_pr.verification_status, "missing")

    def test_alias_scopes_and_drilldown_uncategorized_ignored_and_attention_scoped_counts(self):
        from app.models.company import AccountMetadata, AccountRole, Company

        with Session(self.engine) as session:
            lidl = Company(name="Lidl")
            session.add(lidl)
            session.commit()
            session.refresh(lidl)
            session.add(AccountMetadata(firefly_account_id=401, role=AccountRole.CHAIN, company_id=lidl.id))

            p_a = Product(name="Diesel Standard", sale_mode="loose_weight", default_unit="l")
            p_b = Product(name="Diesel Premium", sale_mode="loose_weight", default_unit="l")
            session.add_all([p_a, p_b])
            session.commit()
            session.refresh(p_a)
            session.refresh(p_b)

            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=9501,
                        firefly_transaction_id=950,
                        tx_date=date(2026, 11, 20),
                        amount_cents=5000,
                        description="Carburante",
                        normalized_description="carburante",
                        firefly_expense_account_id=401,
                        firefly_expense_account_name="Lidl Fuel",
                        firefly_category_name=None,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9502,
                        firefly_transaction_id=951,
                        tx_date=date(2026, 11, 21),
                        amount_cents=4000,
                        description="Carburante",
                        normalized_description="carburante",
                        firefly_expense_account_id=402,
                        firefly_expense_account_name="Unchained Gas",
                        firefly_category_name=None,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9504,
                        firefly_transaction_id=953,
                        tx_date=date(2026, 11, 21),
                        amount_cents=4500,
                        description="Carburante",
                        normalized_description="carburante",
                        firefly_expense_account_id=401,
                        firefly_expense_account_name="Lidl Fuel",
                        firefly_category_name=None,
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=9503,
                        firefly_transaction_id=952,
                        tx_date=date(2026, 11, 22),
                        amount_cents=1000,
                        description="Carburante",
                        normalized_description="carburante",
                        firefly_expense_account_id=402,
                        firefly_expense_account_name="Unchained Gas",
                        firefly_category_name=None,
                        is_ignored=True,
                    ),
                    # Ignored split with PriceRecord must be excluded from attention queue
                    PriceRecord(
                        product_id=p_a.id,
                        firefly_account_id=402,
                        recorded_date=date(2026, 11, 22),
                        regular_price=10.0,
                        paid_price=10.0,
                        quantity=None,
                        unit="l",
                        firefly_transaction_id=952,
                        transaction_journal_id=9503,
                        source_type="firefly_sync",
                        verification_status="missing",
                    ),
                    # Active attention items across two stores
                    PriceRecord(
                        product_id=p_a.id,
                        firefly_account_id=401,
                        recorded_date=date(2026, 11, 20),
                        regular_price=50.0,
                        paid_price=50.0,
                        quantity=None,
                        unit="l",
                        verification_status="missing",
                    ),
                    PriceRecord(
                        product_id=p_b.id,
                        firefly_account_id=402,
                        recorded_date=date(2026, 11, 21),
                        regular_price=40.0,
                        paid_price=40.0,
                        quantity=1.0,
                        unit="l",
                        normalized_unit_price=40.0,
                        verification_status="needs_review",
                    ),
                ]
            )
            session.commit()
            lidl_id, pa_id, pb_id = lidl.id, p_a.id, p_b.id

        # Uncategorized drilldown + company_id/account_id/ignored filtering
        uncat = self.client.get(
            "/api/v1/firefly-sync/backlog/splits?normalized_description=carburante&category_name=__uncategorized__&status=unassociated"
        ).json()
        self.assertEqual(uncat["occurrence_count"], 3)
        self.assertEqual(len(uncat["chains"]), 1)
        self.assertEqual(len(uncat["unchained_stores"]), 1)

        ign = self.client.get(
            "/api/v1/firefly-sync/backlog/splits?normalized_description=carburante&category_name=__uncategorized__&status=ignored"
        ).json()
        self.assertEqual(ign["occurrence_count"], 1)
        self.assertEqual(ign["unchained_stores"][0]["journal_ids"], [9503])

        # Scoped attention counts reflect active filters and exclude ignored split 9503
        with patch("app.services.firefly_backlog.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={401: "Lidl Fuel", 402: "Unchained Gas"})):
            att_all = self.client.get("/api/v1/firefly-sync/backlog/attention").json()
            self.assertEqual(att_all["missing_count"], 1)
            self.assertEqual(att_all["needs_review_count"], 1)

            att_lidl = self.client.get(f"/api/v1/firefly-sync/backlog/attention?company_id={lidl_id}").json()
            self.assertEqual(att_lidl["missing_count"], 1)
            self.assertEqual(att_lidl["needs_review_count"], 0)
            self.assertEqual(len(att_lidl["items"]), 1)

        # Test alias_scope="none", "store", and "auto" across mixed chain/unchained splits
        async def mock_get_tx(tx_id):
            jid_map = {950: "9501", 951: "9502", 953: "9504"}
            return {"id": str(tx_id), "attributes": {"group_title": "Gas", "transactions": [{"transaction_journal_id": jid_map[tx_id], "description": "Carburante"}]}}

        async def mock_put_tx(tx_id, payload):
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            r_none = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": pa_id, "transaction_journal_ids": [9501], "alias_scope": "none"},
            )
            self.assertEqual(r_none.status_code, 202)
            self._wait_for_job(r_none.json()["id"])
            with Session(self.engine) as session:
                self.assertEqual(
                    session.exec(select(ItemFireflyAlias).where(ItemFireflyAlias.normalized_description == "carburante")).all(),
                    [],
                )

            r_store = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": pa_id, "transaction_journal_ids": [9504], "alias_scope": "store"},
            )
            self.assertEqual(r_store.status_code, 202)
            self._wait_for_job(r_store.json()["id"])

            # Reset 9504 description back to "Carburante" before auto-mixed link or use 9502 + fresh 9504
            with Session(self.engine) as session:
                sp9504 = session.exec(
                    select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 9504)
                ).first()
                sp9504.description = "Carburante"
                sp9504.normalized_description = "carburante"
                session.add(sp9504)
                session.commit()

            r_auto_mixed = self.client.post(
                "/api/v1/firefly-sync/backlog/link",
                json={"product_id": pb_id, "transaction_journal_ids": [9504, 9502], "alias_scope": "auto"},
            )
            self.assertEqual(r_auto_mixed.status_code, 202)
            self._wait_for_job(r_auto_mixed.json()["id"])

            with Session(self.engine) as session:
                aliases = session.exec(
                    select(ItemFireflyAlias).where(ItemFireflyAlias.normalized_description == "carburante")
                ).all()
                by_scope = {a.scope_key: a.product_id for a in aliases}
                self.assertEqual(by_scope, {"store:401": pa_id, "global": pb_id})

    def seed_merged_purchase(self, *parts: tuple[int, int]):
        day = date(2021, 1, 3)
        with Session(self.engine) as session:
            prices = []
            for jid, euros in parts:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_date=day,
                    amount_cents=euros * 100, description="Item", normalized_description="item",
                    firefly_expense_account_id=20, linked_product_id=self.product_id,
                ))
                prices.append(PriceRecord(
                    product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, source_type="firefly_sync",
                    paid_price=euros, regular_price=euros,
                ))
            session.add_all(prices)
            session.commit()
            member_ids = [price.id for price in prices]
        merge = self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": member_ids})
        self.assertEqual(merge.status_code, 201, merge.text)
        return member_ids, merge.json()

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_full_sync_dissolves_only_affected_merges_and_stops_rereading_deleted_groups(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        pair_ids, _ = self.seed_merged_purchase((551, 2), (561, 3))
        other_ids, other = self.seed_merged_purchase((552, 5), (571, 5))
        self.assertEqual(self.spending_and_price_history(), (15, 2, 2))

        vouchers = self.group(55, (551, "withdrawal", 1, 20), (552, "withdrawal", 1, 20))
        vouchers["attributes"]["transactions"][0]["amount"] = "2.00"
        groups = [vouchers, self.group(57, (571, "withdrawal", 2, 20))]
        with (
            patch("app.api.v1.firefly_sync.firefly_client.get_all_transactions", return_value=groups),
            patch("app.api.v1.firefly_sync.firefly_client.get_transaction_by_id", return_value=None) as reread,
        ):
            for _ in range(2):
                result = self.client.post("/api/v1/firefly-sync/transactions?mode=full")
                self.assertEqual(result.status_code, 200, result.text)
                self.assertEqual(self.spending_and_price_history(), (12, 2, 2))
            reread.assert_awaited_once_with(56)

        with Session(self.engine) as session:
            gid = other["merge_group_id"]
            self.assertEqual(self.stored_ids(session, SplitMergeGroup), [gid])
            splits = session.exec(select(FireflySyncedSplit))
            self.assertEqual({s.transaction_journal_id: s.merge_group_id for s in splits}, {551: None, 552: gid, 571: gid})
            self.assertCountEqual(self.stored_ids(session, PriceRecord), [pair_ids[0], *other_ids, other["id"]])
            voucher = session.get(PriceRecord, pair_ids[0])
            self.assertEqual((voucher.paid_price, voucher.merged_into_group_id), (2, None))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_history_dissolves_a_three_member_merge_on_deletion_not_redirection(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        member_ids, _ = self.seed_merged_purchase((551, 2), (561, 5), (562, 5))
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()

        redirected = self.group(56, (561, "withdrawal", 2, 20), (562, "transfer", 2, 90))
        surviving = self.group(56, (561, "withdrawal", 2, 20))
        url = "/api/v1/accounts/refund-mappings/90/history"
        with (
            patch("app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
                  side_effect=[[redirected], []]),
            patch("app.services.refund_accounts.firefly_client.get_transaction_by_id", return_value=surviving) as reread,
        ):
            self.assertEqual(self.client.post(url).status_code, 200)
            self.assertEqual(self.backlog_review_count(), 1)
            self.assertEqual(self.client.post(url).status_code, 200)
            reread.assert_awaited_once_with(56)

        self.assertEqual(self.backlog_review_count(), 0)
        self.assertEqual(self.stored_price_ids(), member_ids[:2])
        self.assertEqual(self.spending_and_price_history(), (7, 2, 2))

    @patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_merged_refund_is_one_purchase_through_partial_complete_and_replayed_sync(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        now = datetime(2026, 1, 1, tzinfo=timezone.utc)
        with Session(self.engine) as session:
            session.add(FireflySyncState(last_full_sync_at=now, modification_scan_started_at=now))
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            session.commit()
        member_ids, canonical = self.seed_merged_purchase((551, 2), (561, 3))
        gid = canonical["merge_group_id"]

        def verify(status):
            history = self.client.get(f"/api/v1/prices/history/{self.product_id}").json()
            stats = self.client.get("/api/v1/analytics/tags?start_date=2021-01-01&end_date=2021-01-31").json()
            if status is None:
                self.assertEqual((stats["total_spend"], stats["total_purchases"]), (5, 1))
                record, = history["records"]
                self.assertEqual((record["id"], record["paid_price"], record["merged_part_prices"]),
                                 (canonical["id"], 5, [2, 3]))
            else:
                self.assertEqual((stats["total_spend"], stats["total_purchases"]), (0, 0))
                self.assertEqual(history["records"], [])
                self.assertIsNone(history["analysis"])
                self.assertIsNone(stats["items"][0]["latest_unit_price"])
                self.assertEqual(history["refund_merge_groups"], [{"merge_group_id": gid, "status": status}])

        verify(None)
        changes = self.enterContext(patch("app.api.v1.firefly_sync.firefly_client.get_all_transactions_updated_after"))
        self.enterContext(patch("app.api.v1.firefly_sync.firefly_client.get_all_transactions", return_value=[]))
        clock = self.enterContext(patch("app.api.v1.firefly_sync.datetime", wraps=datetime))
        # A movement *from* a liability cannot confirm the outstanding member's return.
        for jid, src, dest, expected in [(551, 1, 90, "needs_review"), (551, 1, 90, "needs_review"),
                                         (561, 90, 2, "needs_review"), (561, 2, 90, "returned"),
                                         (561, 2, 90, "returned")]:
            now += timedelta(days=1)
            clock.now.return_value = now
            group = self.group(jid // 10, (jid, "transfer", src, dest))
            group["attributes"]["transactions"][0]["amount"] = "2.00" if jid == 551 else "3.00"
            changes.return_value = [group]
            result = self.client.post("/api/v1/firefly-sync/transactions")
            self.assertEqual(result.json()["status"], "synced", result.text)
            verify(expected)

        self.assertEqual(self.client.delete("/api/v1/accounts/refund-mappings/90").status_code, 204)
        verify(None)
        self.assertEqual(self.client.get(f"/api/v1/prices/history/{self.product_id}").json()["refund_merge_groups"], [])
        with Session(self.engine) as session:
            self.assertCountEqual(session.exec(select(PriceRecord.id)).all(), [*member_ids, canonical["id"]])
            self.assertEqual(session.exec(select(SplitMergeGroup.id)).all(), [gid])

    def seed_refund_backlog(self) -> int:
        """Store 20 returns to liability 90; every split is EUR 5 "Item". Returns the half-returned merge."""
        day = date(2026, 1, 21)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            group = SplitMergeGroup(product_id=self.product_id)
            session.add(group)
            session.flush()
            for jid, src, dest, linked, ignored, merged in [
                (551, 1, 20, False, False, False), (552, 1, 90, False, False, False),  # sibling of a return
                (560, 90, 1, False, False, False),  # reimbursement
                (571, 1, 20, True, False, False), (572, 1, 90, True, False, False),
                (581, 1, 90, False, True, False),  # ignored, then returned
                (591, 1, 90, True, False, True), (592, 1, 20, True, False, True),  # voucher/card, one moved
            ]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_date=day, amount_cents=500,
                    description="Item", normalized_description="item", firefly_category_name="Groceries",
                    firefly_source_account_id=src, firefly_expense_account_id=dest, is_ignored=ignored,
                    linked_product_id=self.product_id if linked else None,
                    merge_group_id=group.id if merged else None,
                ))
                if linked:
                    session.add(PriceRecord(
                        product_id=self.product_id, firefly_account_id=20, recorded_date=day,
                        transaction_journal_id=jid, firefly_transaction_id=jid // 10, source_type="firefly_sync",
                        paid_price=5, regular_price=5, verification_status="missing",
                        merged_into_group_id=group.id if merged else None,
                    ))
            session.add(PriceRecord(
                product_id=self.product_id, firefly_account_id=20, recorded_date=day, source_type="firefly_sync",
                paid_price=10, regular_price=10, verification_status="needs_review", merge_group_id=group.id,
            ))
            session.commit()
            return group.id

    @patch("app.services.firefly_backlog.firefly_client.resolve_expense_account_names", new_callable=AsyncMock)
    def test_refund_movements_leave_backlog_surfaces_until_mapping_is_removed(self, resolve_names):
        resolve_names.return_value = {20: "Store"}
        self.seed_refund_backlog()
        statuses = ("unassociated", "linked", "ignored")

        def assert_surfaces(journals, counts, queue):
            for status in statuses:
                groups = self.client.get("/api/v1/firefly-sync/backlog", params={"status": status}).json()["groups"]
                self.assertEqual(sorted(j for g in groups for j in g["journal_ids"]), journals[status], status)
                drill = self.client.get("/api/v1/firefly-sync/backlog/splits", params={
                    "normalized_description": "item", "category_name": "Groceries", "status": status}).json()
                self.assertEqual(sorted(j for b in drill["unchained_stores"] for j in b["journal_ids"]),
                                 journals[status], status)
                self.assertEqual(drill["occurrence_count"], len(journals[status]))
            backlog = self.client.get("/api/v1/firefly-sync/backlog").json()
            status = self.client.get("/api/v1/firefly-sync/status").json()
            self.assertEqual(tuple(backlog[k] for k in ("total_unassociated", "linked_count", "ignored_count",
                                                        "needs_attention_count", "refund_review_count")), counts)
            self.assertEqual(tuple(status[k] for k in ("unassociated_count", "linked_count", "ignored_count",
                                                       "needs_attention_count")), counts[:4])
            self.assertEqual(status["total_cached_splits"], 8)
            attention = self.client.get("/api/v1/firefly-sync/backlog/attention").json()
            self.assertEqual(sorted(i["transaction_journal_id"] or 0 for i in attention["items"]), queue)
            self.assertEqual(attention["missing_count"] + attention["needs_review_count"], counts[3])

        # The half-returned merge is an exception, not a purchase awaiting a price.
        assert_surfaces({"unassociated": [551], "linked": [571], "ignored": []}, (1, 1, 0, 1, 1), [571])
        self.assertEqual(self.client.delete("/api/v1/accounts/refund-mappings/90").status_code, 204)
        assert_surfaces({"unassociated": [551, 552, 560], "linked": [571, 572, 591, 592], "ignored": [581]},
                        (3, 4, 1, 3, 0), [0, 571, 572])

    def test_link_rejects_excluded_journals_before_aliases_or_jobs(self):
        gid = self.seed_refund_backlog()
        link = "/api/v1/firefly-sync/backlog/link"
        for jids in ([551, 552], [560], [581], [592]):
            res = self.client.post(link, json={"product_id": self.product_id, "transaction_journal_ids": jids,
                                               "alias_scope": "global"})
            self.assertEqual(res.status_code, 409, res.text)
            self.assertIn(str(jids[-1]), res.json()["detail"])
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(ItemFireflyAlias)).all(), [])
            self.assertEqual(session.exec(select(FireflySyncJob)).all(), [])
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertTrue(rows[581].is_ignored)
            self.assertEqual((rows[591].merge_group_id, rows[592].merge_group_id), (gid, gid))
            self.assertIsNone(rows[551].linked_product_id)

        puts = []

        async def get_tx(tx_id):
            return {"id": str(tx_id), "attributes": {"transactions": [
                {"transaction_journal_id": "551", "description": "Item"},
                {"transaction_journal_id": "552", "description": "Item"},
            ]}}

        async def put_tx(tx_id, payload):
            puts.append(payload["transactions"])
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=put_tx),
        ):
            res = self.client.post(link, json={"product_id": self.product_id, "transaction_journal_ids": [551]})
            self.assertEqual(res.status_code, 202, res.text)
            self.assertEqual(self._wait_for_job(res.json()["id"])["status"], "completed")
        self.assertEqual(puts[0][1], {"transaction_journal_id": 552})
        with Session(self.engine) as session:
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual((rows[551].linked_product_id, rows[552].linked_product_id), (self.product_id, None))

    def test_ignore_restore_and_unlink_reject_excluded_journals_without_changes(self):
        self.seed_refund_backlog()

        def snapshot():
            with Session(self.engine) as session:
                return (
                    sorted((r.transaction_journal_id, r.is_ignored, r.linked_product_id, r.merge_group_id)
                           for r in session.exec(select(FireflySyncedSplit))),
                    sorted((p.id, p.transaction_journal_id, p.merge_group_id, p.merged_into_group_id)
                           for p in session.exec(select(PriceRecord))),
                    sorted(g.id for g in session.exec(select(SplitMergeGroup))),
                )

        before = snapshot()
        actions = [
            ("/api/v1/firefly-sync/backlog/ignore", {"ignored": True}),
            ("/api/v1/firefly-sync/backlog/ignore", {"ignored": False}),
            ("/api/v1/firefly-sync/backlog/unlink", {}),
        ]
        # Sibling + return, reimbursement, linked return, ignored-then-returned, half-returned merge.
        for path, body in actions:
            for jids in ([551, 552], [560], [572], [581], [592]):
                with self.subTest(path=path, body=body, jids=jids):
                    res = self.client.post(path, json={**body, "transaction_journal_ids": jids})
                    self.assertEqual(res.status_code, 409, res.text)
                    self.assertIn(str(jids[-1]), res.json()["detail"])
        self.assertEqual(snapshot(), before)

        res = self.client.post("/api/v1/firefly-sync/backlog/ignore", json={"transaction_journal_ids": [551]})
        self.assertEqual(res.status_code, 200, res.text)
        with Session(self.engine) as session:
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual((rows[551].is_ignored, rows[552].is_ignored), (True, False))

    def patch_firefly_rewrite(self, groups, on_get=None, on_put=None) -> dict:
        """Serves `groups` ({tx_id: [(journal_id, description)]}) and records PUT splits by tx."""
        puts = {}

        async def get_tx(tx_id):
            if on_get:
                on_get(tx_id)
            return {"id": str(tx_id), "attributes": {"transactions": [
                {"transaction_journal_id": str(jid), "description": desc} for jid, desc in groups[tx_id]
            ]}}

        async def put_tx(tx_id, payload):
            puts[tx_id] = payload["transactions"]
            if on_put:
                on_put(tx_id)
            return {"data": {"id": str(tx_id)}}

        remote = "app.services.firefly_sync_jobs.firefly_client"
        self.enterContext(patch(f"{remote}.get_transaction_by_id", side_effect=get_tx))
        self.enterContext(patch(f"{remote}.update_transaction", side_effect=put_tx))
        return puts

    def confirm_refund_account(self, liability: int, store: int) -> None:
        with Session(self.engine) as session:
            if session.get(RefundAccountMapping, liability) is None:
                session.add(RefundAccountMapping(liability_account_id=liability, store_account_id=store))
                session.commit()

    def test_queued_link_job_rechecks_returns_before_rewrite_and_price_upsert(self):
        with Session(self.engine) as session:
            for jid, dest in [(551, 20), (552, 90), (561, 91), (571, 90)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_date=date(2026, 1, 21),
                    amount_cents=500, description="Item", normalized_description="item",
                    firefly_source_account_id=1, firefly_expense_account_id=dest,
                ))
            session.commit()
        # 90 is confirmed after the link was queued; 91 while Firefly was rewriting tx 56.
        puts = self.patch_firefly_rewrite(
            {55: [(551, "Item"), (552, "Item")], 56: [(561, "Item")], 57: [(571, "Item")]},
            on_get=lambda tx_id: self.confirm_refund_account(90, 20),
            on_put=lambda tx_id: tx_id == 56 and self.confirm_refund_account(91, 21),
        )

        res = self.client.post("/api/v1/firefly-sync/backlog/link", json={
            "product_id": self.product_id, "transaction_journal_ids": [551, 552, 561, 571]})
        self.assertEqual(res.status_code, 202, res.text)
        job = self._wait_for_job(res.json()["id"])

        self.assertEqual(sorted(puts), [55, 56])
        self.assertEqual(puts[55][0]["description"], "Mele Rosse Bio 600g")
        self.assertEqual(puts[55][1], {"transaction_journal_id": 552})
        self.assertEqual(
            tuple(job[k] for k in ("status", "total_splits", "processed_splits", "updated_splits",
                                   "processed_transactions", "updated_transactions", "failed_count")),
            ("completed", 2, 2, 2, 3, 2, 0),
        )
        with Session(self.engine) as session:
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual(sorted(j for j, r in rows.items() if r.linked_product_id), [551])
            self.assertEqual({rows[j].description for j in (552, 561, 571)}, {"Item"})
            self.assertEqual(session.exec(select(PriceRecord.transaction_journal_id)).all(), [551])

    def test_product_propagation_targets_and_preview_leave_out_returns(self):
        day, name = date(2026, 1, 21), "Mele Rosse Bio 600g"
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=90, store_account_id=20))
            for jid, dest, linked, desc in [
                (551, 20, True, "Old"), (552, 90, True, "Old"),  # kept purchase and its returned sibling
                (571, 90, True, "Old"),  # a returned companion receipt line
                (591, 90, False, name), (592, 20, False, name),  # receipt not linked yet: matched by description
            ]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=jid // 10, tx_date=day, amount_cents=500,
                    description=desc, normalized_description=desc.lower(), firefly_source_account_id=1,
                    firefly_expense_account_id=dest, linked_product_id=self.product_id if linked else None,
                ))
            for tx_id in (57, 59):
                receipt = Receipt(firefly_account_id=20, purchase_date=day, total_amount=5, firefly_transaction_id=tx_id)
                session.add(receipt)
                session.flush()
                session.add(ReceiptItem(receipt_id=receipt.id, product_id=self.product_id, paid_price=5, line_total=5))
            session.commit()
        puts = self.patch_firefly_rewrite({55: [(551, "Old"), (552, "Old")], 59: [(591, name), (592, name)]})

        self.assertEqual(self.client.get(f"/api/v1/products/{self.product_id}").json()["affected_firefly_count"], 2)
        res = self.client.post(f"/api/v1/products/{self.product_id}/propagate-firefly")
        self.assertEqual(res.status_code, 202, res.text)
        self.assertEqual((res.json()["total_transactions"], res.json()["total_splits"]), (2, 2))
        job = self._wait_for_job(res.json()["id"])

        self.assertEqual((job["status"], job["updated_transactions"], job["processed_splits"]), ("completed", 2, 2))
        self.assertEqual(sorted(puts), [55, 59])
        self.assertEqual((puts[55][1], puts[59][0]), ({"transaction_journal_id": 552}, {"transaction_journal_id": 591}))
        self.assertEqual({puts[55][0]["description"], puts[59][1]["description"]}, {name})
        with Session(self.engine) as session:
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual(sorted(j for j, r in rows.items() if r.linked_product_id), [551, 552, 571, 592])
            self.assertEqual([rows[j].description for j in (551, 552, 571)], [name, "Old", "Old"])
            self.assertEqual((rows[552].tags_json, rows[591].tags_json), ("[]", "[]"))

    def test_merge_and_unmerge_voucher_split_price_records_and_history_hydration(self):
        with Session(self.engine) as session:
            pasta = Product(
                name="Pasta Integrale 600g",
                sale_mode="packaged",
                pack_count=1,
                unit_size=600.0,
                default_unit="g",
                package_size=600.0,
            )
            session.add(pasta)
            session.commit()
            session.refresh(pasta)
            pasta_id = pasta.id

        mock_txs = [
            {
                "id": "501",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "5011",
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": "0.90",
                            "description": "Pasta Integrale 600g",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        },
                    ]
                },
            },
            {
                "id": "502",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "5021",
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": "0.60",
                            "description": "Pasta Integrale 600g",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        },
                        {
                            "transaction_journal_id": "5022",
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": "1.50",
                            "description": "Pasta Integrale 600g",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        },
                    ]
                },
            },
            {
                "id": "503",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "5031",
                            "type": "withdrawal",
                            "date": "2026-11-20T10:00:00+00:00",
                            "amount": "1.50",
                            "description": "Pasta Integrale 600g",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        },
                    ]
                },
            },
        ]
        with patch("app.api.v1.firefly_sync.firefly_client.get_all_transactions", new=AsyncMock(return_value=mock_txs)):
            sync_resp = self.client.post("/api/v1/firefly-sync/transactions", params={"mode": "full"})
            self.assertEqual(sync_resp.status_code, 200)

        with Session(self.engine) as session:
            splits = session.exec(select(FireflySyncedSplit)).all()
            by_jid = {s.transaction_journal_id: s for s in splits}
            self.assertEqual(by_jid[5011].tx_time, "18:34:00")
            self.assertEqual(by_jid[5031].tx_time, "10:00:00")
            for jid in (5011, 5021, 5022, 5031):
                sp = by_jid[jid]
                sp.linked_product_id = pasta_id
                session.add(sp)
                session.add(
                    PriceRecord(
                        product_id=pasta_id,
                        firefly_account_id=20,
                        recorded_date=sp.tx_date,
                        regular_price=round(sp.amount_cents / 100.0, 2),
                        paid_price=round(sp.amount_cents / 100.0, 2),
                        is_discount=False,
                        quantity=1.0,
                        unit="g",
                        package_size=600.0,
                        normalized_unit_price=round((sp.amount_cents / 100.0) / 0.6, 3),
                        normalized_regular_price=round((sp.amount_cents / 100.0) / 0.6, 3),
                        firefly_transaction_id=sp.firefly_transaction_id,
                        transaction_journal_id=jid,
                        source_type="firefly_sync",
                        verification_status="verified",
                    )
                )
            session.commit()

        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            hist_before = self.client.get(f"/api/v1/prices/history/{pasta_id}")
            self.assertEqual(hist_before.status_code, 200)
            before_data = hist_before.json()
            self.assertEqual(len(before_data["records"]), 4)
            self.assertEqual(before_data["analysis"]["all_time_low"], 0.60)
            by_price = {r["transaction_journal_id"]: r for r in before_data["records"]}
            self.assertEqual(by_price[5011]["recorded_time"], "18:34:00")
            self.assertEqual(by_price[5031]["recorded_time"], "10:00:00")

            merge_resp = self.client.post(
                "/api/v1/prices/merge",
                json={
                    "product_id": pasta_id,
                    "price_record_ids": [by_price[5011]["id"], by_price[5021]["id"]],
                },
            )
            self.assertEqual(merge_resp.status_code, 201)
            merged = merge_resp.json()
            self.assertEqual(merged["paid_price"], 1.50)
            self.assertEqual(merged["source_type"], "merged_firefly_sync")
            self.assertEqual(merged["recorded_time"], "18:34:00")
            self.assertEqual(merged["merged_split_count"], 2)
            self.assertEqual(merged["merged_part_prices"], [0.90, 0.60])
            self.assertAlmostEqual(merged["normalized_unit_price"], 2.50, places=2)
            group_id = merged["merge_group_id"]
            self.assertIsNotNone(group_id)

            hist_after = self.client.get(f"/api/v1/prices/history/{pasta_id}").json()
            self.assertEqual(len(hist_after["records"]), 3)
            self.assertEqual(hist_after["analysis"]["all_time_low"], 1.50)

            # Member record cannot be edited while merged
            patch_member = self.client.patch(
                f"/api/v1/prices/{by_price[5011]['id']}",
                json={"quantity": 2.0},
            )
            self.assertEqual(patch_member.status_code, 409)

            # Canonical merged record can be edited locally
            patch_merged = self.client.patch(
                f"/api/v1/prices/{merged['id']}",
                json={"is_discount": True, "regular_price": 2.00},
            )
            self.assertEqual(patch_merged.status_code, 200)
            self.assertEqual(patch_merged.json()["merged_split_count"], 2)

            # Unmerge restores exact original 4 records
            unmerge_resp = self.client.delete(f"/api/v1/prices/merge/{group_id}")
            self.assertEqual(unmerge_resp.status_code, 204)

            hist_restored = self.client.get(f"/api/v1/prices/history/{pasta_id}").json()
            self.assertEqual(len(hist_restored["records"]), 4)
            self.assertEqual(hist_restored["analysis"]["all_time_low"], 0.60)

    def test_merge_price_records_validation_errors(self):
        with Session(self.engine) as session:
            p2 = Product(name="Altro Prodotto", sale_mode="packaged", default_unit="pcs")
            session.add(p2)
            session.commit()
            session.refresh(p2)
            p2_id = p2.id

            splits_data = [
                (6011, 601, date(2026, 11, 20), "18:34:00", 20, 90, self.product_id),
                (6012, 602, date(2026, 11, 20), "10:00:00", 20, 60, self.product_id),  # diff time
                (6013, 603, date(2026, 11, 21), "18:34:00", 20, 60, self.product_id),  # diff date
                (6014, 604, date(2026, 11, 20), "18:34:00", 21, 60, self.product_id),  # diff store
                (6015, 605, date(2026, 11, 20), "18:34:00", 20, 60, p2_id),            # diff product
                (6016, 606, date(2026, 11, 20), "18:34:00", 20, 60, self.product_id),  # valid match
            ]
            pr_ids = {}
            for jid, tx_id, dt, tm, acc, cents, pid in splits_data:
                session.add(
                    FireflySyncedSplit(
                        transaction_journal_id=jid,
                        firefly_transaction_id=tx_id,
                        tx_date=dt,
                        tx_time=tm,
                        amount_cents=cents,
                        description="Item",
                        normalized_description="item",
                        firefly_expense_account_id=acc,
                        linked_product_id=pid,
                    )
                )
                pr = PriceRecord(
                    product_id=pid,
                    firefly_account_id=acc,
                    recorded_date=dt,
                    regular_price=cents / 100.0,
                    paid_price=cents / 100.0,
                    quantity=1.0,
                    unit="g",
                    firefly_transaction_id=tx_id,
                    transaction_journal_id=jid,
                    source_type="firefly_sync",
                )
                session.add(pr)
                session.flush()
                pr_ids[jid] = pr.id

            receipt_pr = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 20),
                regular_price=1.50,
                paid_price=1.50,
                quantity=1.0,
                unit="g",
                source_type="receipt",
            )
            session.add(receipt_pr)
            session.commit()
            receipt_pr_id = receipt_pr.id

        # < 2 unique IDs
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6011]]}).status_code,
            422,
        )
        # Different time
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6012]]}).status_code,
            422,
        )
        # Different date
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6013]]}).status_code,
            422,
        )
        # Different store
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6014]]}).status_code,
            422,
        )
        # Different product
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6015]]}).status_code,
            422,
        )
        # Non-firefly_sync record
        self.assertEqual(
            self.client.post("/api/v1/prices/merge", json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], receipt_pr_id]}).status_code,
            422,
        )
        # Valid merge then attempt re-merge
        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            ok = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6016]]},
            )
            self.assertEqual(ok.status_code, 201)
            self.assertEqual(
                self.client.post(
                    "/api/v1/prices/merge",
                    json={"product_id": self.product_id, "price_record_ids": [pr_ids[6011], pr_ids[6016]]},
                ).status_code,
                422,
            )

    def test_merged_splits_excluded_from_attention_queue_preserved_on_sync_and_dissolved_on_unlink(self):
        with Session(self.engine) as session:
            s1 = FireflySyncedSplit(
                transaction_journal_id=7011,
                firefly_transaction_id=701,
                tx_date=date(2026, 11, 20),
                tx_time="18:34:00",
                amount_cents=90,
                description="Mele Rosse Bio",
                normalized_description="mele rosse bio",
                firefly_expense_account_id=20,
                firefly_expense_account_name="Conad",
                linked_product_id=self.product_id,
            )
            s2 = FireflySyncedSplit(
                transaction_journal_id=7021,
                firefly_transaction_id=702,
                tx_date=date(2026, 11, 20),
                tx_time="18:34:00",
                amount_cents=60,
                description="Mele Rosse Bio",
                normalized_description="mele rosse bio",
                firefly_expense_account_id=20,
                firefly_expense_account_name="Conad",
                linked_product_id=self.product_id,
            )
            p1 = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 20),
                regular_price=0.90,
                paid_price=0.90,
                quantity=None,
                unit="g",
                firefly_transaction_id=701,
                transaction_journal_id=7011,
                source_type="firefly_sync",
                verification_status="missing",
            )
            p2 = PriceRecord(
                product_id=self.product_id,
                firefly_account_id=20,
                recorded_date=date(2026, 11, 20),
                regular_price=0.60,
                paid_price=0.60,
                quantity=None,
                unit="g",
                firefly_transaction_id=702,
                transaction_journal_id=7021,
                source_type="firefly_sync",
                verification_status="missing",
            )
            session.add_all([s1, s2, p1, p2])
            session.commit()
            session.refresh(p1)
            session.refresh(p2)
            p1_id, p2_id = p1.id, p2.id

        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            merge_resp = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": self.product_id, "price_record_ids": [p1_id, p2_id]},
            )
            self.assertEqual(merge_resp.status_code, 201)
            group_id = merge_resp.json()["merge_group_id"]

        # Attention queue & status badge must NOT surface the 2 hidden missing member records
        att_resp = self.client.get("/api/v1/firefly-sync/backlog/attention")
        self.assertEqual(att_resp.status_code, 200)
        self.assertEqual(att_resp.json()["missing_count"], 0)
        self.assertEqual(att_resp.json()["items"], [])
        status_resp = self.client.get("/api/v1/firefly-sync/status")
        self.assertEqual(status_resp.status_code, 200)
        self.assertEqual(status_resp.json()["needs_attention_count"], 0)

        # Re-syncing Firefly preserves merge_group_id and tx_time
        mock_txs = [
            {
                "id": "701",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "7011",
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": "0.90",
                            "description": "Mele Rosse Bio",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        }
                    ]
                },
            },
            {
                "id": "702",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "7021",
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": "0.60",
                            "description": "Mele Rosse Bio",
                            "destination_id": "20",
                            "destination_name": "Conad",
                            "category_name": "Groceries",
                            "tags": [],
                        }
                    ]
                },
            },
        ]
        with patch("app.api.v1.firefly_sync.firefly_client.get_all_transactions", new=AsyncMock(return_value=mock_txs)):
            resync = self.client.post("/api/v1/firefly-sync/transactions", params={"mode": "full"})
            self.assertEqual(resync.status_code, 200)

        with Session(self.engine) as session:
            for jid in (7011, 7021):
                sp = session.exec(
                    select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == jid)
                ).first()
                self.assertEqual(sp.merge_group_id, group_id)

        # Propagating product updates BOTH underlying Firefly transactions
        updated_txs: list[int] = []

        async def mock_get_tx(tx_id: int):
            jid = 7011 if tx_id == 701 else 7021
            amt = "0.90" if tx_id == 701 else "0.60"
            return {
                "id": str(tx_id),
                "attributes": {
                    "group_title": None,
                    "transactions": [
                        {
                            "transaction_journal_id": str(jid),
                            "type": "withdrawal",
                            "date": "2026-11-20T18:34:00+00:00",
                            "amount": amt,
                            "description": "Mele Rosse Bio",
                            "source_id": "1",
                            "destination_id": "20",
                            "category_name": "Groceries",
                            "tags": [],
                        }
                    ],
                },
            }

        async def mock_put_tx(tx_id: int, payload: dict):
            updated_txs.append(tx_id)
            return {"data": {"id": str(tx_id)}}

        with (
            patch("app.services.firefly_sync_jobs.firefly_client.get_transaction_by_id", side_effect=mock_get_tx),
            patch("app.services.firefly_sync_jobs.firefly_client.update_transaction", side_effect=mock_put_tx),
        ):
            prop_resp = self.client.post(f"/api/v1/products/{self.product_id}/propagate-firefly")
            self.assertEqual(prop_resp.status_code, 202)
            self._wait_for_job(prop_resp.json()["id"])

        self.assertEqual(set(updated_txs), {701, 702})

        # Unlinking one split dissolves the merge group and restores sibling split cleanly
        unlink_resp = self.client.post(
            "/api/v1/firefly-sync/backlog/unlink",
            json={"transaction_journal_ids": [7011]},
        )
        self.assertEqual(unlink_resp.status_code, 200)
        with Session(self.engine) as session:
            sp_7021 = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 7021)
            ).first()
            self.assertIsNone(sp_7021.merge_group_id)
            remaining_prices = session.exec(
                select(PriceRecord).where(PriceRecord.product_id == self.product_id)
            ).all()
            self.assertEqual([r.transaction_journal_id for r in remaining_prices], [7021])
            self.assertIsNone(remaining_prices[0].merged_into_group_id)

    def test_loose_weight_merge_attention_queue_multi_split_merge_and_unknown_unmerge_404(self):
        with Session(self.engine) as session:
            apples = Product(
                name="Mele Loose",
                sale_mode="loose_weight",
                pack_count=1,
                unit_size=1.0,
                default_unit="kg",
                package_size=1.0,
            )
            session.add(apples)
            session.commit()
            session.refresh(apples)
            apples_id = apples.id

            split_specs = [
                (8101, 810, 50),
                (8102, 811, 70),
                (8103, 812, 80),
            ]
            pr_ids = []
            for jid, tx_id, cents in split_specs:
                session.add(
                    FireflySyncedSplit(
                        transaction_journal_id=jid,
                        firefly_transaction_id=tx_id,
                        tx_date=date(2026, 11, 22),
                        tx_time="19:15:00",
                        amount_cents=cents,
                        description="Mele Loose",
                        normalized_description="mele loose",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        linked_product_id=apples_id,
                    )
                )
                pr = PriceRecord(
                    product_id=apples_id,
                    firefly_account_id=20,
                    recorded_date=date(2026, 11, 22),
                    regular_price=cents / 100.0,
                    paid_price=cents / 100.0,
                    quantity=None,
                    unit="kg",
                    firefly_transaction_id=tx_id,
                    transaction_journal_id=jid,
                    source_type="firefly_sync",
                    verification_status="missing",
                )
                session.add(pr)
                session.flush()
                pr_ids.append(pr.id)
            session.commit()

        with (
            patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})),
            patch("app.services.firefly_backlog.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})),
        ):
            merge_resp = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": apples_id, "price_record_ids": pr_ids},
            )
            self.assertEqual(merge_resp.status_code, 201)
            merged = merge_resp.json()
            self.assertEqual(merged["paid_price"], 2.00)
            self.assertIsNone(merged["quantity"])
            self.assertIsNone(merged["normalized_unit_price"])
            self.assertEqual(merged["verification_status"], "missing")
            self.assertEqual(merged["merged_split_count"], 3)
            self.assertEqual(merged["merged_part_prices"], [0.50, 0.70, 0.80])

            att_resp = self.client.get("/api/v1/firefly-sync/backlog/attention")
            self.assertEqual(att_resp.status_code, 200)
            att_data = att_resp.json()
            self.assertEqual(att_data["missing_count"], 1)
            self.assertEqual(len(att_data["items"]), 1)
            self.assertEqual(att_data["items"][0]["price_record_id"], merged["id"])
            self.assertEqual(att_data["items"][0]["paid_price"], 2.00)

            verify_resp = self.client.patch(
                f"/api/v1/prices/{merged['id']}",
                json={"quantity": 1000.0, "unit": "g", "confirm_verified": True},
            )
            self.assertEqual(verify_resp.status_code, 200)
            self.assertEqual(verify_resp.json()["verification_status"], "verified")
            self.assertEqual(verify_resp.json()["normalized_unit_price"], 2.0)

            att_after = self.client.get("/api/v1/firefly-sync/backlog/attention").json()
            self.assertEqual(att_after["missing_count"], 0)
            self.assertEqual(att_after["items"], [])

            not_found_unmerge = self.client.delete("/api/v1/prices/merge/999999")
            self.assertEqual(not_found_unmerge.status_code, 404)

    def test_merge_group_dissolved_on_ignore_and_product_delete_and_sync_upsert(self):
        from app.services.firefly_sync_jobs import _upsert_price_record_for_split_values

        with Session(self.engine) as session:
            p_other = Product(
                name="Pasta Altra",
                sale_mode="packaged",
                pack_count=1,
                unit_size=500.0,
                default_unit="g",
                package_size=500.0,
            )
            session.add(p_other)
            session.commit()
            session.refresh(p_other)
            p_other_id = p_other.id

            # Group A (8201, 8202) -> test _upsert_price_record_for_split_values update & relink + ignore
            # Group B (8301, 8302) -> test DELETE /products/{id}
            pair_defs = [
                (8201, 820, 100, self.product_id),
                (8202, 821, 50, self.product_id),
                (8301, 830, 120, self.product_id),
                (8302, 831, 80, self.product_id),
            ]
            pr_by_jid = {}
            for jid, tx_id, cents, pid in pair_defs:
                session.add(
                    FireflySyncedSplit(
                        transaction_journal_id=jid,
                        firefly_transaction_id=tx_id,
                        tx_date=date(2026, 11, 23),
                        tx_time="12:00:00",
                        amount_cents=cents,
                        description="Test Product",
                        normalized_description="test product",
                        firefly_expense_account_id=20,
                        firefly_expense_account_name="Conad",
                        linked_product_id=pid,
                    )
                )
                pr = PriceRecord(
                    product_id=pid,
                    firefly_account_id=20,
                    recorded_date=date(2026, 11, 23),
                    regular_price=cents / 100.0,
                    paid_price=cents / 100.0,
                    quantity=1.0,
                    unit="g",
                    package_size=600.0,
                    firefly_transaction_id=tx_id,
                    transaction_journal_id=jid,
                    source_type="firefly_sync",
                    verification_status="verified",
                )
                session.add(pr)
                session.flush()
                pr_by_jid[jid] = pr.id
            session.commit()

        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            m_a = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": self.product_id, "price_record_ids": [pr_by_jid[8201], pr_by_jid[8202]]},
            )
            self.assertEqual(m_a.status_code, 201)
            group_a_id = m_a.json()["merge_group_id"]
            canonical_a_id = m_a.json()["id"]

            m_b = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": self.product_id, "price_record_ids": [pr_by_jid[8301], pr_by_jid[8302]]},
            )
            self.assertEqual(m_b.status_code, 201)
            group_b_id = m_b.json()["merge_group_id"]

        # 1. Updating amount_cents on a merged split updates canonical paid_price & normalized_unit_price
        with Session(self.engine) as session:
            sp_8201 = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 8201)
            ).first()
            sp_8201.amount_cents = 150  # 1.50 + 0.50 = 2.00
            session.add(sp_8201)
            session.flush()
            _upsert_price_record_for_split_values(
                session,
                product_id=self.product_id,
                default_unit="g",
                package_size=600.0,
                split=sp_8201,
            )
            session.commit()
            canonical_a = session.get(PriceRecord, canonical_a_id)
            self.assertIsNotNone(canonical_a)
            self.assertEqual(canonical_a.paid_price, 2.00)
            # €2.00 per 600 g package
            self.assertEqual(canonical_a.normalized_unit_price, 3.333)

        # 2. Ignoring one split dissolves its merge group and restores sibling
        ignore_resp = self.client.post(
            "/api/v1/firefly-sync/backlog/ignore",
            json={"transaction_journal_ids": [8201], "ignored": True},
        )
        self.assertEqual(ignore_resp.status_code, 200)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(SplitMergeGroup, group_a_id))
            self.assertIsNone(session.get(PriceRecord, canonical_a_id))
            sp_8202 = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 8202)
            ).first()
            self.assertIsNone(sp_8202.merge_group_id)
            pr_8202 = session.get(PriceRecord, pr_by_jid[8202])
            self.assertIsNone(pr_8202.merged_into_group_id)

            # Re-test _upsert_price_record_for_split_values dissolving when product_id changes
            # Use Group B split 8301 relinked to p_other_id
            sp_8301 = session.exec(
                select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == 8301)
            ).first()
            _upsert_price_record_for_split_values(
                session,
                product_id=p_other_id,
                default_unit="g",
                package_size=500.0,
                split=sp_8301,
            )
            session.commit()
            self.assertIsNone(session.get(SplitMergeGroup, group_b_id))
            pr_8302 = session.get(PriceRecord, pr_by_jid[8302])
            self.assertIsNone(pr_8302.merged_into_group_id)

        # 3. Re-merge Group B on self.product_id, then DELETE /products/{id} dissolves group cleanly
        with patch("app.api.v1.prices.firefly_client.resolve_expense_account_names", new=AsyncMock(return_value={20: "Conad"})):
            # Restore 8301 back to self.product_id for delete test
            with Session(self.engine) as session:
                pr_8301 = session.get(PriceRecord, pr_by_jid[8301])
                pr_8301.product_id = self.product_id
                session.add(pr_8301)
                session.commit()
            m_b2 = self.client.post(
                "/api/v1/prices/merge",
                json={"product_id": self.product_id, "price_record_ids": [pr_by_jid[8301], pr_by_jid[8302]]},
            )
            self.assertEqual(m_b2.status_code, 201)
            group_b2_id = m_b2.json()["merge_group_id"]

        del_resp = self.client.delete(f"/api/v1/products/{self.product_id}")
        self.assertEqual(del_resp.status_code, 204)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(SplitMergeGroup, group_b2_id))
            for jid in (8301, 8302):
                sp = session.exec(
                    select(FireflySyncedSplit).where(FireflySyncedSplit.transaction_journal_id == jid)
                ).first()
                self.assertIsNone(sp.merge_group_id)
                self.assertIsNone(sp.linked_product_id)


if __name__ == "__main__":
    unittest.main()

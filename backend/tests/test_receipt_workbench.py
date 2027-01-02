import hashlib
import logging
import os
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from io import BytesIO
from pathlib import Path
from unittest.mock import AsyncMock, patch

import alembic.config
import filetype
import httpx2
import pillow_heif
from alembic import command
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, inspect, pool, text
from sqlmodel import Session, SQLModel, select

from app.services.receipt_splits import (
    _allocate_weighted_cents,
    _expand_billable_split_units,
    _partition_split_units_for_vouchers,
)
from app.core.config import settings
from app.core.database import get_session
from app.main import app, run_db_migrations
from app.models.account_metadata import RefundAccountMapping
from app.models.company import Company, CompanyAccountLink
from app.models.firefly_cache import FireflySyncedSplit
from app.models.price import PriceRecord
from app.models.product import Brand, Product
from app.models.receipt import Receipt, ReceiptAttachment, ReceiptItem, ReceiptItemJournal
from app.services import firefly_deletions
from app.services.pricing import compute_deal_analysis, normalize_unit_price

pillow_heif.register_heif_opener()


def echoed_group(group_id, payload):
    rows = [
        {"transaction_journal_id": str(group_id * 10 + i), "external_id": split.get("external_id")}
        for i, split in enumerate(payload["transactions"], start=1)
    ]
    return {"data": {"id": str(group_id), "attributes": {"transactions": rows[::-1]}}}


class PricingAndSplitMathTests(unittest.TestCase):
    def test_pricing_normalization_pcs_and_median(self):
        self.assertEqual(normalize_unit_price(3.00, 1.0, "pcs", 6.0), 0.5)
        self.assertEqual(normalize_unit_price(6.00, 2.0, "pcs", 6.0), 0.5)
        self.assertEqual(normalize_unit_price(1.49, 1.0, "g", 500.0), 2.98)
        self.assertIsNone(normalize_unit_price(0.0, 1.0, "pcs", 1.0))

        # Even-length regular price list must average the two middle values (median)
        analysis = compute_deal_analysis(
            current_price=1.80,
            regular_price=2.00,
            history_prices=[1.80, 2.50],
            history_regular_prices=[2.00, 3.00],
            normalized_current_price=3.60,
            normalized_prices=[3.60, 5.00],
            normalized_regular_prices=[4.00, 6.00],
        )
        self.assertEqual(analysis["baseline_regular_price"], 2.5)
        self.assertEqual(analysis["normalized_baseline_regular_price"], 5.0)
        self.assertEqual(analysis["deal_rating"], "ALL_TIME_LOW")

    def test_allocate_receipt_cents_floor_and_discount(self):
        items = [
            ReceiptItem(
                receipt_id=1, product_id=1, quantity=1, unit="pcs",
                package_size=1, paid_price=10.00, regular_price=10.00, line_total=10.00,
            ),
            ReceiptItem(
                receipt_id=1, product_id=2, quantity=1, unit="pcs",
                package_size=1, paid_price=0.05, regular_price=0.05, line_total=0.05,
            ),
        ]
        units = _expand_billable_split_units(items)
        allocated = _allocate_weighted_cents([w for _, w, _ in units], 105)
        self.assertEqual(sum(allocated), 105)
        self.assertTrue(all(c >= 1 for c in allocated))

    def test_sequential_boundary_partitioning_crossover_and_exact(self):
        items = [
            ReceiptItem(
                id=1, receipt_id=1, product_id=1, quantity=1, unit="pcs",
                package_size=1, paid_price=6.00, line_total=6.00,
            ),
            ReceiptItem(
                id=2, receipt_id=1, product_id=2, quantity=1, unit="pcs",
                package_size=1, paid_price=8.00, line_total=8.00,
            ),
            ReceiptItem(
                id=3, receipt_id=1, product_id=3, quantity=1, unit="pcs",
                package_size=1, paid_price=4.00, line_total=4.00,
            ),
        ]
        units = [(i, w, "") for i, w in zip(items, [600, 800, 400])]
        allocated = [600, 800, 400]

        # Crossover case: voucher covers 10.32 -> item 2 splits 4.32 + 3.68
        v_splits, c_splits = _partition_split_units_for_vouchers(units, allocated, 1032)
        self.assertEqual(sum(c for _, c, _ in v_splits), 1032)
        self.assertEqual(sum(c for _, c, _ in c_splits), 768)
        self.assertEqual(v_splits[-1][0].product_id, 2)
        self.assertIn("[Voucher]", v_splits[-1][2])
        self.assertEqual(c_splits[0][0].product_id, 2)
        self.assertIn("[Card Remainder]", c_splits[0][2])

        # Exact boundary case: voucher covers 14.00 -> item 2 stays whole on voucher, no €0.00 split on card
        v_exact, c_exact = _partition_split_units_for_vouchers(units, allocated, 1400)
        self.assertEqual([i.product_id for i, _, _ in v_exact], [1, 2])
        self.assertEqual([i.product_id for i, _, _ in c_exact], [3])
        self.assertEqual(v_exact[-1][2], "")
        self.assertEqual(c_exact[0][2], "")


class ReceiptsApiAndMigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_companion.db"
        self.storage_dir = Path(self.tmpdir.name) / "receipts"
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        self.orig_storage_dir = settings.STORAGE_DIR
        settings.STORAGE_DIR = str(self.storage_dir)

        self.engine = create_engine(
            f"sqlite:///{self.db_path}",
            connect_args={"check_same_thread": False},
        )
        run_db_migrations(self.engine)

        def override_get_session():
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_session] = override_get_session
        self.client = TestClient(app)

        with Session(self.engine, expire_on_commit=False) as session:
            company = Company(name="Conad")
            session.add(company)
            session.commit()

            link = CompanyAccountLink(firefly_account_id=101, company_id=company.id)
            brand = Brand(name="De Cecco")
            session.add(link)
            session.add(brand)
            session.commit()

            pasta = Product(
                name="Penne Rigate N.41",
                brand_id=brand.id,
                default_unit="g",
                package_size=500.0,
            )
            bags = Product(
                name="Bio Carrier Bag",
                default_unit="pcs",
                package_size=1.0,
            )
            promo_sample = Product(
                name="Promo Sample",
                default_unit="pcs",
                package_size=1.0,
            )
            session.add_all([pasta, bags, promo_sample])
            session.commit()

            self.company_id = company.id
            self.active_account_id = 101
            self.inactive_account_id = 102
            self.pasta_id = pasta.id
            self.bags_id = bags.id
            self.promo_sample_id = promo_sample.id

        # Setup standard FireflyClient mocks
        async def mock_get_acc(aid: int):
            if aid == 101:
                return {
                    "id": "101",
                    "attributes": {"name": "Conad Via Roma", "active": True},
                }
            if aid == 102:
                return {
                    "id": "102",
                    "attributes": {"name": "Inactive Store", "active": False},
                }
            return None

        async def mock_resolve_names(aids: set[int]):
            mapping = {
                101: "Conad Via Roma",
                102: "Inactive Store",
                99: "Lidl North",
            }
            return {aid: mapping.get(aid, f"Account #{aid}") for aid in aids}

        patcher_receipts_get = patch(
            "app.api.v1.receipts.firefly_client.get_expense_account",
            side_effect=mock_get_acc,
        )
        patcher_receipts_res = patch(
            "app.api.v1.receipts.firefly_client.resolve_expense_account_names",
            side_effect=mock_resolve_names,
        )
        patcher_prices_res = patch(
            "app.api.v1.prices.firefly_client.resolve_expense_account_names",
            side_effect=mock_resolve_names,
        )
        patcher_comp_get = patch(
            "app.api.v1.companies.firefly_client.get_expense_account",
            side_effect=mock_get_acc,
        )

        patcher_receipts_get.start()
        patcher_receipts_res.start()
        patcher_prices_res.start()
        patcher_comp_get.start()

        self.addCleanup(patcher_receipts_get.stop)
        self.addCleanup(patcher_receipts_res.stop)
        self.addCleanup(patcher_prices_res.stop)
        self.addCleanup(patcher_comp_get.stop)

    def tearDown(self):
        app.dependency_overrides.clear()
        settings.STORAGE_DIR = self.orig_storage_dir
        self.engine.dispose()
        self.tmpdir.cleanup()

    def test_startup_migrations_keep_application_loggers_enabled(self):
        self.assertFalse(logging.getLogger("app.services.refund_accounts").disabled)

    def test_create_receipt_price_history_and_freebie(self):
        empty_hist = self.client.get(f"/api/v1/prices/history/{self.pasta_id}")
        self.assertEqual(empty_hist.status_code, 200)
        empty_body = empty_hist.json()
        self.assertEqual(empty_body["default_unit"], "g")
        self.assertIsNone(empty_body["analysis"])
        self.assertEqual(empty_body["records"], [])

        payload = {
            "firefly_account_id": self.active_account_id,
            "purchase_date": "2026-11-10",
            "basket_discount": 0.50,
            "source_account_id": 1,
            "payment_mode": "single",
            "items": [
                {
                    "product_id": self.pasta_id,
                    "quantity": 2,
                    "unit": "g",
                    "package_size": 500,
                    "paid_price": 1.85,
                    "regular_price": 2.10,
                    "is_discount": True,
                },
                {
                    "product_id": self.promo_sample_id,
                    "quantity": 1,
                    "unit": "pcs",
                    "package_size": 1,
                    "paid_price": 0.0,
                    "regular_price": 1.0,
                    "is_discount": True,
                },
            ],
        }
        res = self.client.post("/api/v1/receipts/", json=payload)
        self.assertEqual(res.status_code, 200, res.text)
        created = res.json()
        self.assertEqual(created["total_amount"], 3.20)
        self.assertEqual(created["basket_discount"], 0.50)
        self.assertEqual(len(created["items"]), 2)
        self.assertEqual(created["store_name"], "Conad Via Roma")

        hist = self.client.get(f"/api/v1/prices/history/{self.pasta_id}")
        self.assertEqual(hist.status_code, 200)
        hist_body = hist.json()
        self.assertEqual(len(hist_body["records"]), 1)
        self.assertEqual(hist_body["records"][0]["store_name"], "Conad Via Roma")
        self.assertEqual(hist_body["analysis"]["normalized_current_price"], 3.7)
        self.assertEqual(hist_body["analysis"]["normalized_baseline_regular_price"], 4.2)

    def test_identical_receipt_lines_keep_distinct_price_identities(self):
        line = {"product_id": self.pasta_id, "quantity": 1, "unit": "g", "package_size": 500, "paid_price": 1.85}
        res = self.client.post("/api/v1/receipts/", json={
            "firefly_account_id": self.active_account_id,
            "purchase_date": "2026-11-10",
            "source_account_id": 1,
            "payment_mode": "single",
            "items": [line, dict(line), {**line, "product_id": self.bags_id, "unit": "pcs", "package_size": 1, "paid_price": 0.10}],
        })
        self.assertEqual(res.status_code, 200, res.text)
        item_ids = [item["id"] for item in res.json()["items"]]
        self.assertEqual(len(set(item_ids)), 3)

        with Session(self.engine) as session:
            session.add(
                PriceRecord(
                    product_id=self.pasta_id,
                    firefly_account_id=self.active_account_id,
                    recorded_date=date(2026, 11, 10),
                    regular_price=1.85,
                    paid_price=1.85,
                    quantity=1.0,
                    unit="g",
                    package_size=500,
                    normalized_unit_price=3.7,
                    normalized_regular_price=3.7,
                    source_type="manual",
                )
            )
            session.commit()

        with Session(self.engine) as session:
            lines = {item.id: item for item in session.exec(select(ReceiptItem)).all()}
            prices = session.exec(select(PriceRecord).order_by(PriceRecord.id)).all()
        receipt_prices = [p for p in prices if p.source_type == "receipt"]
        self.assertEqual(sorted(p.receipt_item_id for p in receipt_prices), sorted(item_ids))
        for price in receipt_prices:
            own_line = lines[price.receipt_item_id]
            self.assertEqual((price.product_id, price.paid_price), (own_line.product_id, own_line.paid_price))
        self.assertEqual([p.receipt_item_id for p in prices if p.source_type == "manual"], [None])

        hist = self.client.get(f"/api/v1/prices/history/{self.pasta_id}")
        self.assertEqual(hist.status_code, 200, hist.text)
        hist_records = hist.json()["records"]
        self.assertEqual(len(hist_records), 3)
        self.assertIn("manual", {r["source_type"] for r in hist_records})

        summary = self.client.get("/api/v1/prices/summary")
        self.assertEqual(summary.status_code, 200, summary.text)
        pasta_summary = next(s for s in summary.json() if s["product_id"] == self.pasta_id)
        self.assertEqual(pasta_summary["record_count"], 3)

    def test_legacy_manual_price_post_endpoint_removed(self):
        openapi_paths = set(app.openapi()["paths"].keys())
        self.assertNotIn("/api/v1/prices/", openapi_paths)
        self.assertIn(self.client.post("/api/v1/prices/", json={}).status_code, (404, 405))

    def test_create_receipt_computes_total_and_rejects_invalid_totals(self):
        # Reject receipts whose computed total (items - basket_discount) is <= 0
        for discount in (2.00, 5.00):
            non_positive_res = self.client.post(
                "/api/v1/receipts/",
                json={
                    "firefly_account_id": self.active_account_id,
                    "purchase_date": "2026-11-10",
                    "basket_discount": discount,
                    "source_account_id": 1,
                    "payment_mode": "single",
                    "items": [
                        {
                            "product_id": self.pasta_id,
                            "quantity": 1,
                            "unit": "g",
                            "package_size": 500,
                            "paid_price": 2.00,
                        }
                    ],
                },
            )
            self.assertEqual(non_positive_res.status_code, 422)

        # Client-supplied total_amount is ignored in favor of server-computed total
        tampered_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-10",
                "total_amount": 999.99,
                "source_account_id": 1,
                "payment_mode": "single",
                "items": [
                    {
                        "product_id": self.pasta_id,
                        "quantity": 1,
                        "unit": "g",
                        "package_size": 500,
                        "paid_price": 2.00,
                    }
                ],
            },
        )
        self.assertEqual(tampered_res.status_code, 200, tampered_res.text)
        self.assertEqual(tampered_res.json()["total_amount"], 2.00)

        # Non-finite item float is rejected
        inf_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-10",
                "source_account_id": 1,
                "payment_mode": "single",
                "items": [
                    {
                        "product_id": self.pasta_id,
                        "quantity": 1,
                        "unit": "g",
                        "package_size": 500,
                        "paid_price": "inf",
                    }
                ],
            },
        )
        self.assertEqual(inf_res.status_code, 422)

    def test_attachment_security_and_heif_to_jpeg(self):
        receipt_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-10",
                "source_account_id": 1,
                "payment_mode": "single",
                "items": [
                    {
                        "product_id": self.pasta_id,
                        "quantity": 1,
                        "unit": "g",
                        "package_size": 500,
                        "paid_price": 2.00,
                    }
                ],
            },
        )
        receipt_id = receipt_res.json()["id"]

        # Reject spoofed file extension
        spoofed = self.client.post(
            f"/api/v1/receipts/{receipt_id}/attachments",
            files={"file": ("fake.jpg", b"not an image at all", "image/jpeg")},
        )
        self.assertEqual(spoofed.status_code, 415)

        # Reject > 15MB
        oversized = self.client.post(
            f"/api/v1/receipts/{receipt_id}/attachments",
            files={"file": ("huge.jpg", b"x" * (15 * 1024 * 1024 + 10), "image/jpeg")},
        )
        self.assertEqual(oversized.status_code, 413)

        # Real HEIF/HEIC upload -> converted to RGB JPEG
        heif_buf = BytesIO()
        Image.new("RGB", (24, 16), color=(20, 120, 220)).save(heif_buf, format="HEIF")
        heif_res = self.client.post(
            f"/api/v1/receipts/{receipt_id}/attachments",
            files={"file": ("IMG_1234.heic", heif_buf.getvalue(), "image/heic")},
        )
        self.assertEqual(heif_res.status_code, 200, heif_res.text)
        att = heif_res.json()
        self.assertEqual(att["file_type"], "image/jpeg")
        self.assertTrue(att["stored_path"].endswith(".jpg"))
        saved_file = self.storage_dir / att["stored_path"]
        self.assertTrue(saved_file.exists())
        self.assertEqual(saved_file.read_bytes()[:3], b"\xff\xd8\xff")

        # Stream inline
        stream_res = self.client.get(
            f"/api/v1/receipts/{receipt_id}/attachments/{att['id']}"
        )
        self.assertEqual(stream_res.status_code, 200)
        self.assertEqual(stream_res.headers["content-type"], "image/jpeg")

    def add_receipt(self) -> int:
        with Session(self.engine) as session:
            receipt = Receipt(firefly_account_id=self.active_account_id)
            session.add(receipt)
            session.commit()
            return receipt.id

    @staticmethod
    def png_attachment() -> tuple[bytes, str]:
        buffer = BytesIO()
        Image.new("RGB", (2, 2), color=(10, 20, 30)).save(buffer, format="PNG")
        payload = buffer.getvalue()
        sha256 = hashlib.sha256(payload).hexdigest()
        return payload, f"{sha256[:2]}/{sha256}.png"

    def fast_fail_engine(self):
        """A second connection pool whose lock attempts fail instead of waiting."""
        engine = create_engine(
            f"sqlite:///{self.db_path}",
            connect_args={"check_same_thread": False, "timeout": 0},
        )
        self.addCleanup(engine.dispose)
        return engine

    def test_attachment_cleanup_keeps_a_file_an_upload_is_committing(self):
        receipt_id = self.add_receipt()
        payload, stored_path = self.png_attachment()
        written, release = threading.Event(), threading.Event()
        write_bytes = Path.write_bytes

        def write_then_pause(path, data):
            result = write_bytes(path, data)
            written.set()
            release.wait(5)
            return result

        with (
            patch.object(Path, "write_bytes", autospec=True, side_effect=write_then_pause),
            ThreadPoolExecutor(max_workers=1) as pool,
        ):
            upload = pool.submit(
                self.client.post, f"/api/v1/receipts/{receipt_id}/attachments",
                files={"file": ("photo.png", payload, "image/png")},
            )
            try:
                self.assertTrue(written.wait(5))
                with (
                    Session(self.fast_fail_engine()) as session,
                    self.assertLogs("app.services.firefly_deletions", "WARNING") as logs,
                ):
                    firefly_deletions.remove_unreferenced_attachment_files(session, {stored_path})
                self.assertTrue((self.storage_dir / stored_path).exists())
            finally:
                release.set()
            response = upload.result(5)

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(logs.output, [
            "WARNING:app.services.firefly_deletions:Storage lock unavailable; keeping attachment "
            f"files ['{stored_path}']: database is locked",
        ])
        with Session(self.engine) as session:
            firefly_deletions.remove_unreferenced_attachment_files(session, {stored_path})
        download = self.client.get(f"/api/v1/receipts/{receipt_id}/attachments/{response.json()['id']}")
        self.assertEqual((download.status_code, download.content), (200, payload))

    def test_upload_reports_busy_storage_while_attachment_cleanup_holds_the_lock(self):
        receipt_id = self.add_receipt()
        payload, stored_path = self.png_attachment()
        leftover = self.storage_dir / stored_path
        leftover.parent.mkdir(parents=True)
        leftover.write_bytes(payload)
        checked, release = threading.Event(), threading.Event()
        unlink = Path.unlink

        def pause_then_unlink(path, missing_ok=False):
            checked.set()
            release.wait(5)
            return unlink(path, missing_ok=missing_ok)

        def remove_leftover():
            with Session(self.engine) as session:
                firefly_deletions.remove_unreferenced_attachment_files(session, {stored_path})

        fast_engine = self.fast_fail_engine()

        def fast_fail_session():
            with Session(fast_engine) as session:
                yield session

        app.dependency_overrides[get_session] = fast_fail_session
        url = f"/api/v1/receipts/{receipt_id}/attachments"
        files = {"file": ("photo.png", payload, "image/png")}
        with (
            patch.object(Path, "unlink", autospec=True, side_effect=pause_then_unlink),
            ThreadPoolExecutor(max_workers=1) as pool,
        ):
            removal = pool.submit(remove_leftover)
            try:
                self.assertTrue(checked.wait(5))
                busy = self.client.post(url, files=files)
            finally:
                release.set()
            removal.result(5)

        self.assertEqual((busy.status_code, busy.json()), (503, {"detail": "Attachment storage is busy; retry the upload"}))
        self.assertFalse(leftover.exists())
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(ReceiptAttachment)).all(), [])
        retry = self.client.post(url, files=files)
        self.assertEqual(retry.status_code, 200, retry.text)
        download = self.client.get(f"{url}/{retry.json()['id']}")
        self.assertEqual((download.status_code, download.content), (200, payload))

    def test_upload_fails_without_a_reference_when_its_receipt_is_deleted_meanwhile(self):
        receipt_id = self.add_receipt()
        payload, stored_path = self.png_attachment()
        guess = filetype.guess

        def delete_receipt_then_guess(data):
            with Session(self.engine) as session:
                session.delete(session.get(Receipt, receipt_id))
                session.commit()
            return guess(data)

        with patch("app.api.v1.receipts.filetype.guess", side_effect=delete_receipt_then_guess):
            response = self.client.post(
                f"/api/v1/receipts/{receipt_id}/attachments",
                files={"file": ("photo.png", payload, "image/png")},
            )

        self.assertEqual((response.status_code, response.json()), (404, {"detail": "Receipt not found"}))
        self.assertFalse((self.storage_dir / stored_path).exists())
        with Session(self.engine) as session:
            self.assertEqual(session.exec(select(ReceiptAttachment)).all(), [])

    def journal_links(self, group_id):
        with Session(self.engine) as session:
            return dict(session.exec(
                select(ReceiptItemJournal.transaction_journal_id, ReceiptItemJournal.receipt_item_id)
                .where(ReceiptItemJournal.firefly_transaction_id == group_id)
            ).all())

    def assert_refund_survives_sale_mode_change(self, items, refunded_line, refund_cents, net_price):
        response = self.client.patch(f"/api/v1/products/{self.pasta_id}", json={"sale_mode": "loose_weight"})
        self.assertEqual(response.status_code, 200, response.text)
        response = self.client.post("/api/v1/receipts/", json={
            "firefly_account_id": self.active_account_id, "source_account_id": 1,
            "purchase_date": "2026-01-21", "items": items,
        })
        self.assertEqual(response.status_code, 200, response.text)
        receipt = response.json()
        line = receipt["items"][refunded_line]
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
            patch("app.api.v1.receipts.firefly_client.create_transaction",
                  side_effect=lambda p: echoed_group(55, p)) as create,
        ):
            response = self.client.post(f"/api/v1/receipts/{receipt['id']}/push-to-firefly")
            self.assertEqual(response.status_code, 200, response.text)
        sent = create.call_args.args[0]["transactions"]
        self.assertEqual(len(sent), len(items))
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=510, store_account_id=self.active_account_id))
            for index, row in enumerate(sent):
                cents = round(float(row["amount"]) * 100) - (refund_cents if index == refunded_line else 0)
                session.add(FireflySyncedSplit(
                    transaction_journal_id=551 + index, firefly_transaction_id=55, tx_date=date(2026, 1, 21),
                    amount_cents=cents, description=row["description"], normalized_description=row["description"].lower(),
                    firefly_source_account_id=1, firefly_expense_account_id=self.active_account_id,
                ))
            session.add(FireflySyncedSplit(
                transaction_journal_id=559, firefly_transaction_id=55, tx_date=date(2026, 1, 21),
                amount_cents=refund_cents, description=line["product"]["name"],
                normalized_description=line["product"]["name"].lower(),
                firefly_source_account_id=1, firefly_expense_account_id=510,
            ))
            session.commit()

        queue = "/api/v1/firefly-sync/backlog/refund-reviews"
        before = self.client.get(queue).json()
        case, = before["items"]
        self.assertEqual((case["kind"], case["journal_ids"]), ("partial_refund", [559]))
        candidate, = case["candidates"]
        self.assertEqual((candidate["receipt_item_id"], candidate["net_paid_price"]), (line["id"], net_price))
        stats_before = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats_before["total_spend"], stats_before["total_purchases"]),
                         (receipt["total_amount"] - line["line_total"], len(items) - 1))

        response = self.client.patch(f"/api/v1/products/{self.pasta_id}", json={"sale_mode": "packaged"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.get(queue).json(), before)
        stats_after = self.client.get("/api/v1/analytics/tags").json()
        self.assertEqual((stats_after["total_spend"], stats_after["total_purchases"]),
                         (stats_before["total_spend"], stats_before["total_purchases"]))
        self.assertEqual(self.client.get(f"/api/v1/prices/history/{line['product_id']}").json()["records"], [])
        stored = self.client.get(f"/api/v1/receipts/{receipt['id']}").json()
        self.assertEqual([(i["quantity"], i["paid_price"], i["line_total"]) for i in stored["items"]],
                         [(i["quantity"], i["paid_price"], i["line_total"]) for i in receipt["items"]])

    def test_receipt_refund_survives_its_product_sale_mode_change(self):
        self.assert_refund_survives_sale_mode_change(
            [{"product_id": self.pasta_id, "quantity": 2, "total_price": 10}],
            refunded_line=0, refund_cents=500, net_price=2.5,
        )

    def test_receipt_refund_survives_another_product_sale_mode_change(self):
        self.assert_refund_survives_sale_mode_change(
            [{"product_id": self.pasta_id, "quantity": 1.5, "total_price": 6},
             {"product_id": self.bags_id, "quantity": 1, "paid_price": 10}],
            refunded_line=1, refund_cents=300, net_price=7,
        )

    def test_saved_receipts_keep_their_own_sale_mode_when_pushed(self):
        receipts = []
        for mode, amounts in [("packaged", [500, 500]), ("loose_weight", [1000])]:
            response = self.client.patch(f"/api/v1/products/{self.pasta_id}", json={"sale_mode": mode})
            self.assertEqual(response.status_code, 200, response.text)
            response = self.client.post("/api/v1/receipts/", json={
                "firefly_account_id": self.active_account_id, "source_account_id": 1,
                "items": [{"product_id": self.pasta_id, "quantity": 2, "paid_price": 5}],
            })
            self.assertEqual(response.status_code, 200, response.text)
            receipts.append((response.json()["id"], amounts))

        for receipt_id, amounts in receipts:
            with (
                self.subTest(receipt_id=receipt_id),
                patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
                patch("app.api.v1.receipts.firefly_client.create_transaction",
                      side_effect=lambda p: echoed_group(800 + receipt_id, p)) as create,
            ):
                response = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual([round(float(s["amount"]) * 100) for s in create.call_args.args[0]["transactions"]],
                                 amounts)

    def test_push_matches_reordered_identical_splits_and_leaves_unproven_journals_for_review(self):
        line = {"product_id": self.pasta_id, "paid_price": 5}
        receipt = self.client.post("/api/v1/receipts/", json={
            "firefly_account_id": self.active_account_id, "source_account_id": 1,
            "items": [{**line, "quantity": 2}, line],
        }).json()
        multi, single = [item["id"] for item in receipt["items"]]
        push_url = f"/api/v1/receipts/{receipt['id']}/push-to-firefly"

        def malformed_echo(payload):
            result = echoed_group(802, payload)
            third, second, first = result["data"]["attributes"]["transactions"]
            third.pop("external_id")
            second["transaction_journal_id"] = first["transaction_journal_id"]
            return result

        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
            patch("app.api.v1.receipts.firefly_client.create_transaction", side_effect=lambda p: echoed_group(801, p)),
        ):
            res = self.client.post(push_url)
            self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(self.journal_links(801), {8011: multi, 8012: multi, 8013: single})

        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
            patch("app.api.v1.receipts.firefly_client.delete_transaction", side_effect=httpx2.ConnectError("timeout")),
            patch("app.api.v1.receipts.firefly_client.create_transaction") as create_again,
        ):
            res = self.client.post(push_url, json={"force": True})
        self.assertEqual(res.status_code, 502)
        create_again.assert_not_awaited()
        self.assertEqual(self.client.get(f"/api/v1/receipts/{receipt['id']}").json()["firefly_transaction_id"], 801)

        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}]),
            patch("app.api.v1.receipts.firefly_client.delete_transaction", return_value=None),
            patch("app.api.v1.receipts.firefly_client.create_transaction", side_effect=malformed_echo),
        ):
            res = self.client.post(push_url, json={"force": True})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["firefly_transaction_id"], 802)
        self.assertEqual(self.journal_links(802), {})
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=510, store_account_id=self.active_account_id))
            session.add(FireflySyncedSplit(
                firefly_transaction_id=802, transaction_journal_id=8021, tx_date=date(2026, 12, 1),
                amount_cents=500, description="Pasta", normalized_description="pasta", firefly_expense_account_id=510,
            ))
            session.commit()
        backlog = self.client.get("/api/v1/firefly-sync/backlog").json()
        self.assertEqual(backlog["refund_review_count"], 1)

    def test_missing_card_echo_cannot_confirm_a_voucher_card_line_return(self):
        receipt = self.client.post("/api/v1/receipts/", json={
            "firefly_account_id": self.active_account_id, "source_account_id": 1,
            "payment_mode": "split_vouchers", "voucher_account_id": 2, "voucher_count": 1,
            "voucher_unit_value": 5, "items": [{"product_id": self.pasta_id, "paid_price": 10}],
        }).json()

        def partial_echo(payload):
            if payload["transactions"][0]["source_id"] == "2":
                return echoed_group(501, payload)
            return {"data": {"id": "502"}}

        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", return_value=[{"id": "1"}, {"id": "2"}]),
            patch("app.api.v1.receipts.firefly_client.create_transaction", side_effect=partial_echo),
        ):
            res = self.client.post(f"/api/v1/receipts/{receipt['id']}/push-to-firefly")
        self.assertEqual(res.status_code, 200, res.text)
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=510, store_account_id=self.active_account_id))
            session.add(FireflySyncedSplit(
                firefly_transaction_id=501, transaction_journal_id=5011, tx_date=date(2026, 12, 1),
                amount_cents=500, description="Pasta", normalized_description="pasta", firefly_expense_account_id=510,
            ))
            session.commit()
        self.assertEqual(self.client.get("/api/v1/firefly-sync/backlog").json()["refund_review_count"], 1)
        review, = self.client.get("/api/v1/firefly-sync/backlog/refund-reviews").json()["items"]
        self.assertEqual((review["kind"], review["journal_ids"], review["candidates"]), ("partial_receipt", [5011], []))
        self.assertEqual(self.client.get(f"/api/v1/prices/history/{self.pasta_id}").json()["records"], [])

    def test_push_to_firefly_guards_rollback_and_partial_recovery(self):
        # 1. Inactive account blocked on creation
        inactive_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.inactive_account_id,
                "purchase_date": "2026-11-10",
                "source_account_id": 1,
                "items": [{"product_id": self.pasta_id, "paid_price": 2.00}],
            },
        )
        self.assertEqual(inactive_res.status_code, 400)

        # 2. Split vouchers with €0 freebie + rollback compensation & recovery
        split_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-10",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 2,
                "voucher_unit_value": 5.16,
                "items": [
                    {"product_id": self.pasta_id, "quantity": 1, "paid_price": 6.00},
                    {"product_id": self.bags_id, "quantity": 1, "paid_price": 9.00},
                    {"product_id": self.promo_sample_id, "quantity": 1, "paid_price": 0.00},
                ],
            },
        )
        receipt_id = split_res.json()["id"]
        pasta, bags, _ = [item["id"] for item in split_res.json()["items"]]

        asset_accounts_mock = AsyncMock(return_value=[{"id": "1"}, {"id": "2"}])

        def voucher_only(group_id, payload):
            if payload["transactions"][0]["source_id"] == "2":
                return echoed_group(group_id, payload)
            raise httpx2.ConnectError("Firefly timeout on Tx2")

        # Scenario A: Tx1 succeeds, Tx2 fails, rollback succeeds
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_accounts_mock),
            patch(
                "app.api.v1.receipts.firefly_client.create_transaction",
                side_effect=lambda p: voucher_only(901, p),
            ),
            patch(
                "app.api.v1.receipts.firefly_client.delete_transaction",
                AsyncMock(return_value=None),
            ) as mock_del,
        ):
            fail_res = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(fail_res.status_code, 502)
            mock_del.assert_awaited_once_with(901)

        rec_after_rollback = self.client.get(f"/api/v1/receipts/{receipt_id}").json()
        self.assertIsNone(rec_after_rollback["firefly_voucher_transaction_id"])
        self.assertIsNone(rec_after_rollback["firefly_transaction_id"])

        # Scenario B: Tx1 succeeds, Tx2 fails, rollback ALSO fails -> retained for force=true recovery
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_accounts_mock),
            patch(
                "app.api.v1.receipts.firefly_client.create_transaction",
                side_effect=lambda p: voucher_only(902, p),
            ),
            patch(
                "app.api.v1.receipts.firefly_client.delete_transaction",
                AsyncMock(side_effect=httpx2.ConnectError("Delete failed")),
            ),
        ):
            partial_fail = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(partial_fail.status_code, 502)
        self.assertEqual(self.journal_links(902), {9021: pasta, 9022: bags})

        # Without force -> 409 Conflict
        conflict = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
        self.assertEqual(conflict.status_code, 409)

        # Resume with force=True -> only Tx2 (1 split) created, group_title omitted
        create_mock = AsyncMock(side_effect=lambda p: echoed_group(903, p))
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_accounts_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_mock),
        ):
            recovered = self.client.post(
                f"/api/v1/receipts/{receipt_id}/push-to-firefly",
                json={"force": True},
            )
            self.assertEqual(recovered.status_code, 200, recovered.text)
            create_mock.assert_awaited_once()
            call_payload = create_mock.await_args.args[0]
            sent_splits = call_payload["transactions"]
            self.assertEqual(len(sent_splits), 1)
            self.assertNotIn("group_title", call_payload)
            self.assertEqual(sent_splits[0]["amount"], "4.68")

        rec_final = recovered.json()
        self.assertEqual(rec_final["firefly_voucher_transaction_id"], 902)
        self.assertEqual(rec_final["firefly_transaction_id"], 903)
        self.assertEqual(self.journal_links(902), {9021: pasta, 9022: bags})
        self.assertEqual(self.journal_links(903), {9031: bags})

    def test_receipt_purchase_time_custom_and_fallback(self):
        # 1. Explicit purchase_time is saved and sent to Firefly
        res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-15",
                "purchase_time": "09:30:00",
                "source_account_id": 1,
                "payment_mode": "single",
                "items": [{"product_id": self.pasta_id, "paid_price": 2.00}],
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["purchase_time"], "09:30:00")
        receipt_id = data["id"]

        create_mock = AsyncMock(return_value={"data": {"id": "1001"}})
        asset_mock = AsyncMock(return_value=[{"id": "1"}])
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_mock),
        ):
            push_res = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(push_res.status_code, 200, push_res.text)
            create_mock.assert_awaited_once()
            call_payload = create_mock.await_args.args[0]
            self.assertEqual(call_payload["transactions"][0]["date"], "2026-11-15T09:30:00")

        # 2. Null purchase_time falls back to 12:00:00
        with Session(self.engine) as session:
            rec = session.get(Receipt, receipt_id)
            rec.purchase_time = None
            rec.firefly_transaction_id = None
            session.add(rec)
            session.commit()

        create_mock2 = AsyncMock(return_value={"data": {"id": "1002"}})
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_mock2),
        ):
            push_res2 = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(push_res2.status_code, 200, push_res2.text)
            call_payload2 = create_mock2.await_args.args[0]
            self.assertEqual(call_payload2["transactions"][0]["date"], "2026-11-15T12:00:00")

    def test_meal_voucher_full_payment_no_source_account_required(self):
        self.client.put(
            "/api/v1/asset-accounts/2/metadata",
            json={"asset_type": "meal_voucher", "voucher_unit_value": 5.16},
        )
        # Client sends tampered unit value 9.99 and source_account_id=None (100% voucher payment)
        res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": None,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 2,
                "voucher_unit_value": 9.99,
                "items": [{"product_id": self.pasta_id, "paid_price": 10.32}],
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertAlmostEqual(body["voucher_unit_value"], 5.16, places=2)
        self.assertIsNone(body["source_account_id"])

        receipt_id = body["id"]
        asset_mock = AsyncMock(
            return_value=[{"id": "2", "attributes": {"name": "Edenred", "current_balance": "15.48"}}]
        )
        create_mock = AsyncMock(side_effect=lambda p: echoed_group(2001, p))
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_mock),
        ):
            push_res = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(push_res.status_code, 200, push_res.text)
            pushed = push_res.json()
            self.assertEqual(pushed["firefly_voucher_transaction_id"], 2001)
            self.assertIsNone(pushed["firefly_transaction_id"])
            create_mock.assert_awaited_once()
            tx = create_mock.await_args.args[0]["transactions"][0]
            self.assertEqual(tx["amount"], "10.32")
            self.assertEqual(tx["source_id"], "2")
            self.assertEqual(self.journal_links(2001), {20011: body["items"][0]["id"]})

    def test_meal_voucher_over_total_and_insufficient_balance_rejected(self):
        self.client.put(
            "/api/v1/asset-accounts/2/metadata",
            json={"asset_type": "meal_voucher", "voucher_unit_value": 5.16},
        )
        # 1. Voucher face value (10.32) > receipt total (9.00) -> 422 on create
        over_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 2,
                "voucher_unit_value": 5.16,
                "items": [{"product_id": self.pasta_id, "paid_price": 9.00}],
            },
        )
        self.assertEqual(over_res.status_code, 422)

        # 2. Valid create (2 x 5.16 = 10.32 <= 15.00), but live Firefly balance only has 1 usable voucher
        ok_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 2,
                "voucher_unit_value": 5.16,
                "items": [{"product_id": self.pasta_id, "paid_price": 15.00}],
            },
        )
        self.assertEqual(ok_res.status_code, 200, ok_res.text)
        receipt_id = ok_res.json()["id"]

        asset_mock = AsyncMock(
            return_value=[
                {"id": "1", "attributes": {"current_balance": "100.00"}},
                {"id": "2", "attributes": {"current_balance": "5.16"}},
            ]
        )
        with patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock):
            push_res = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(push_res.status_code, 422)

    def test_meal_voucher_max_eight_per_purchase_enforced_on_create_and_push(self):
        self.client.put(
            "/api/v1/asset-accounts/2/metadata",
            json={"asset_type": "meal_voucher", "voucher_unit_value": 5.16},
        )
        # 1. Reject 9 vouchers on create (422)
        over_cap_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 9,
                "voucher_unit_value": 5.16,
                "items": [{"product_id": self.pasta_id, "paid_price": 100.00}],
            },
        )
        self.assertEqual(over_cap_res.status_code, 422)

        # 2. Accept exactly 8 vouchers on create (200)
        at_cap_res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 8,
                "voucher_unit_value": 5.16,
                "items": [{"product_id": self.pasta_id, "paid_price": 100.00}],
            },
        )
        self.assertEqual(at_cap_res.status_code, 200, at_cap_res.text)

        # 3. Legacy stored receipt with 9 vouchers remains readable, but fresh push fails with 422
        with Session(self.engine) as session:
            legacy = Receipt(
                firefly_account_id=self.active_account_id,
                purchase_date=date(2026, 11, 25),
                total_amount=100.00,
                source_account_id=1,
                payment_mode="split_vouchers",
                voucher_account_id=2,
                voucher_count=9,
                voucher_unit_value=5.16,
            )
            session.add(legacy)
            session.flush()
            session.add(
                ReceiptItem(
                    receipt_id=legacy.id,
                    product_id=self.pasta_id,
                    quantity=1,
                    unit="pcs",
                    package_size=1,
                    paid_price=100.00,
                    regular_price=100.00,
                    line_total=100.00,
                )
            )
            session.commit()
            legacy_id = legacy.id

        get_legacy = self.client.get(f"/api/v1/receipts/{legacy_id}")
        self.assertEqual(get_legacy.status_code, 200, get_legacy.text)
        self.assertEqual(get_legacy.json()["voucher_count"], 9)

        asset_mock = AsyncMock(
            return_value=[
                {"id": "1", "attributes": {"current_balance": "200.00"}},
                {"id": "2", "attributes": {"current_balance": "103.20"}},
            ]
        )
        with patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock):
            fresh_push = self.client.post(f"/api/v1/receipts/{legacy_id}/push-to-firefly")
            self.assertEqual(fresh_push.status_code, 422)

        # 4. Card-remainder resume (partial_voucher_only) succeeds on legacy receipt with 9 vouchers
        with Session(self.engine) as session:
            legacy = session.get(Receipt, legacy_id)
            legacy.firefly_voucher_transaction_id = 950
            legacy.firefly_transaction_id = None
            session.add(legacy)
            session.commit()

        create_mock = AsyncMock(side_effect=lambda p: echoed_group(951, p))
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_mock),
        ):
            resume_push = self.client.post(
                f"/api/v1/receipts/{legacy_id}/push-to-firefly",
                json={"force": True},
            )
            self.assertEqual(resume_push.status_code, 200, resume_push.text)
            self.assertEqual(resume_push.json()["firefly_transaction_id"], 951)
            create_mock.assert_awaited_once()
            self.assertEqual(create_mock.await_args.args[0]["transactions"][0]["amount"], "53.56")

        # 5. Full force re-push when card remainder is 0 still fails with 422
        with Session(self.engine) as session:
            legacy = session.get(Receipt, legacy_id)
            legacy.total_amount = 46.44
            legacy.firefly_voucher_transaction_id = 952
            legacy.firefly_transaction_id = None
            session.add(legacy)
            session.commit()

        with patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock):
            full_repush = self.client.post(
                f"/api/v1/receipts/{legacy_id}/push-to-firefly",
                json={"force": True},
            )
            self.assertEqual(full_repush.status_code, 422)

    def test_receipt_group_title_custom_fallback_and_split_threshold(self):
        asset_mock = AsyncMock(return_value=[{"id": "1"}, {"id": "2"}])

        # 1. Single-mode receipt with 2 splits and custom group_title (trimmed)
        res_multi = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-29",
                "source_account_id": 1,
                "payment_mode": "single",
                "group_title": "  Weekend Groceries  ",
                "items": [
                    {"product_id": self.pasta_id, "quantity": 1, "paid_price": 2.00},
                    {"product_id": self.bags_id, "quantity": 1, "paid_price": 1.00},
                ],
            },
        )
        self.assertEqual(res_multi.status_code, 200, res_multi.text)
        self.assertEqual(res_multi.json()["group_title"], "Weekend Groceries")

        create_multi = AsyncMock(return_value={"data": {"id": "3001"}})
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_multi),
        ):
            push_multi = self.client.post(f"/api/v1/receipts/{res_multi.json()['id']}/push-to-firefly")
            self.assertEqual(push_multi.status_code, 200, push_multi.text)
            payload_multi = create_multi.await_args.args[0]
            self.assertEqual(len(payload_multi["transactions"]), 2)
            self.assertEqual(payload_multi["group_title"], "Weekend Groceries")

        # 2. Single-mode receipt with 1 split -> omits group_title even if provided
        res_single = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-29",
                "source_account_id": 1,
                "payment_mode": "single",
                "group_title": "Should Be Omitted",
                "items": [
                    {"product_id": self.pasta_id, "quantity": 1, "paid_price": 2.00},
                ],
            },
        )
        self.assertEqual(res_single.status_code, 200, res_single.text)

        create_single = AsyncMock(return_value={"data": {"id": "3002"}})
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_single),
        ):
            push_single = self.client.post(f"/api/v1/receipts/{res_single.json()['id']}/push-to-firefly")
            self.assertEqual(push_single.status_code, 200, push_single.text)
            payload_single = create_single.await_args.args[0]
            self.assertEqual(len(payload_single["transactions"]), 1)
            self.assertNotIn("group_title", payload_single)

        # 3. Single-mode receipt with 2 splits (qty=2 packaged) and blank group_title -> default Store - Date
        res_blank = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-29",
                "source_account_id": 1,
                "payment_mode": "single",
                "group_title": "   ",
                "items": [
                    {"product_id": self.pasta_id, "quantity": 2, "paid_price": 1.50},
                ],
            },
        )
        self.assertEqual(res_blank.status_code, 200, res_blank.text)
        self.assertIsNone(res_blank.json()["group_title"])

        create_blank = AsyncMock(return_value={"data": {"id": "3003"}})
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_blank),
        ):
            push_blank = self.client.post(f"/api/v1/receipts/{res_blank.json()['id']}/push-to-firefly")
            self.assertEqual(push_blank.status_code, 200, push_blank.text)
            payload_blank = create_blank.await_args.args[0]
            self.assertEqual(len(payload_blank["transactions"]), 2)
            self.assertEqual(payload_blank["group_title"], "Conad Via Roma - 2026-11-29")

        # 4. Split vouchers: Voucher TX has 2 splits (gets group_title), Card TX has 1 split (omits group_title)
        res_sv_one_card = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-29",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 2,
                "voucher_unit_value": 5.16,
                "group_title": "Dinner Prep",
                "items": [
                    {"product_id": self.pasta_id, "quantity": 1, "paid_price": 6.00},
                    {"product_id": self.bags_id, "quantity": 1, "paid_price": 9.00},
                ],
            },
        )
        self.assertEqual(res_sv_one_card.status_code, 200, res_sv_one_card.text)

        create_sv_one_card = AsyncMock(
            side_effect=[{"data": {"id": "3004"}}, {"data": {"id": "3005"}}]
        )
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_sv_one_card),
        ):
            push_sv1 = self.client.post(f"/api/v1/receipts/{res_sv_one_card.json()['id']}/push-to-firefly")
            self.assertEqual(push_sv1.status_code, 200, push_sv1.text)
            voucher_payload = create_sv_one_card.await_args_list[0].args[0]
            card_payload = create_sv_one_card.await_args_list[1].args[0]
            self.assertEqual(len(voucher_payload["transactions"]), 2)
            self.assertEqual(voucher_payload["group_title"], "Dinner Prep")
            self.assertEqual(len(card_payload["transactions"]), 1)
            self.assertNotIn("group_title", card_payload)

        # 5. Split vouchers: Both halves have >= 2 splits -> both get custom group_title
        res_sv_both_multi = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-29",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 1,
                "voucher_unit_value": 5.16,
                "group_title": "Big Shop",
                "items": [
                    {"product_id": self.pasta_id, "quantity": 1, "paid_price": 3.00},
                    {"product_id": self.bags_id, "quantity": 2, "paid_price": 4.00},
                ],
            },
        )
        self.assertEqual(res_sv_both_multi.status_code, 200, res_sv_both_multi.text)

        create_sv_both = AsyncMock(
            side_effect=[{"data": {"id": "3006"}}, {"data": {"id": "3007"}}]
        )
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", create_sv_both),
        ):
            push_sv2 = self.client.post(f"/api/v1/receipts/{res_sv_both_multi.json()['id']}/push-to-firefly")
            self.assertEqual(push_sv2.status_code, 200, push_sv2.text)
            v_payload2 = create_sv_both.await_args_list[0].args[0]
            c_payload2 = create_sv_both.await_args_list[1].args[0]
            self.assertGreaterEqual(len(v_payload2["transactions"]), 2)
            self.assertGreaterEqual(len(c_payload2["transactions"]), 2)
            self.assertEqual(v_payload2["group_title"], "Big Shop")
            self.assertEqual(c_payload2["group_title"], "Big Shop")

    def test_meal_voucher_snapshot_immutability_during_partial_recovery(self):
        self.client.put(
            "/api/v1/asset-accounts/2/metadata",
            json={"asset_type": "meal_voucher", "voucher_unit_value": 5.16},
        )
        # 1. Create and push receipt with 8 vouchers (41.28 vouchers + 8.72 card = 50.00)
        res = self.client.post(
            "/api/v1/receipts/",
            json={
                "firefly_account_id": self.active_account_id,
                "purchase_date": "2026-11-25",
                "source_account_id": 1,
                "payment_mode": "split_vouchers",
                "voucher_account_id": 2,
                "voucher_count": 8,
                "voucher_unit_value": 5.16,
                "items": [{"product_id": self.pasta_id, "paid_price": 50.00}],
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        receipt_id = res.json()["id"]

        # Simulate employer raising unit value to 8.00 AFTER receipt was created,
        # and Tx1 succeeding then Tx2 failing so partial recovery must preserve 5.16 snapshot!
        self.client.put(
            "/api/v1/asset-accounts/2/metadata",
            json={"asset_type": "meal_voucher", "voucher_unit_value": 8.00},
        )
        asset_mock = AsyncMock(
            return_value=[
                {"id": "1", "attributes": {"current_balance": "100.00"}},
                {"id": "2", "attributes": {"current_balance": "51.60"}},
            ]
        )
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch(
                "app.api.v1.receipts.firefly_client.create_transaction",
                AsyncMock(
                    side_effect=[
                        {"data": {"id": "3001"}},
                        httpx2.ConnectError("Tx2 timeout"),
                    ]
                ),
            ),
            patch(
                "app.api.v1.receipts.firefly_client.delete_transaction",
                AsyncMock(side_effect=httpx2.ConnectError("Delete failed")),
            ),
        ):
            partial = self.client.post(f"/api/v1/receipts/{receipt_id}/push-to-firefly")
            self.assertEqual(partial.status_code, 502)

        # Resume with force=True: Tx2 must still use 50.00 - (8 * 5.16) = 8.72, NOT 8.00!
        resume_create = AsyncMock(return_value={"data": {"id": "3002"}})
        with (
            patch("app.api.v1.receipts.firefly_client.get_all_asset_accounts", asset_mock),
            patch("app.api.v1.receipts.firefly_client.create_transaction", resume_create),
        ):
            resumed = self.client.post(
                f"/api/v1/receipts/{receipt_id}/push-to-firefly",
                json={"force": True},
            )
            self.assertEqual(resumed.status_code, 200, resumed.text)
            body = resumed.json()
            self.assertAlmostEqual(body["voucher_unit_value"], 5.16, places=2)
            sent_tx2 = resume_create.await_args.args[0]["transactions"][0]
            self.assertEqual(sent_tx2["amount"], "8.72")

    def test_company_crud_and_account_linking(self):
        # 1. Create company
        res = self.client.post("/api/v1/companies/", json={"name": "Esselunga"})
        self.assertEqual(res.status_code, 201)
        comp_id = res.json()["id"]

        # Duplicate rejection (case-insensitive)
        dup = self.client.post("/api/v1/companies/", json={"name": "  esselunga  "})
        self.assertEqual(dup.status_code, 400)

        # 2. Patch company
        patch_res = self.client.patch(
            f"/api/v1/companies/{comp_id}",
            json={"name": "Esselunga Superstore", "default_category": "Groceries"},
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.json()["name"], "Esselunga Superstore")

        # 3. Assign account to company
        assign_res = self.client.put(
            "/api/v1/companies/accounts/101/company",
            json={"company_id": comp_id},
        )
        self.assertEqual(assign_res.status_code, 200)
        self.assertEqual(assign_res.json()["company_id"], comp_id)

        # Validation: mutual exclusion (both company_id and company_name) -> 422
        mutual_res = self.client.put(
            "/api/v1/companies/accounts/101/company",
            json={"company_id": comp_id, "company_name": "Another Company"},
        )
        self.assertEqual(mutual_res.status_code, 422)

        # Validation: whitespace-only company_name -> 422
        ws_res = self.client.put(
            "/api/v1/companies/accounts/101/company",
            json={"company_name": "   "},
        )
        self.assertEqual(ws_res.status_code, 422)

        # Verify count on GET /companies/
        comps = self.client.get("/api/v1/companies/").json()
        target = next((c for c in comps if c["id"] == comp_id), None)
        self.assertIsNotNone(target)
        self.assertEqual(target["store_count"], 1)

        # 4. Unlink account (even if account is deleted from Firefly -> succeeds without 404)
        unlink_res = self.client.put(
            "/api/v1/companies/accounts/101/company",
            json={"company_id": None, "company_name": None},
        )
        self.assertEqual(unlink_res.status_code, 204)

        # 5. Delete company
        del_res = self.client.delete(f"/api/v1/companies/{comp_id}")
        self.assertEqual(del_res.status_code, 204)

    def test_company_assignment_firefly_502(self):
        with patch(
            "app.api.v1.companies.firefly_client.get_expense_account",
            AsyncMock(side_effect=httpx2.ConnectError("Firefly unreachable")),
        ):
            res = self.client.put(
                "/api/v1/companies/accounts/101/company",
                json={"company_name": "New Co"},
            )
            self.assertEqual(res.status_code, 502)

    def test_firefly_search_and_directory_endpoints(self):
        with (
            patch(
                "app.api.v1.firefly.firefly_client.search_expense_accounts",
                AsyncMock(
                    return_value=[
                        {"id": "102", "attributes": {"name": "Penny Market", "active": True}},
                        {"id": "103", "attributes": {"name": "Conad Closed", "active": False}},
                        {"id": "101", "attributes": {"name": "Conad Via Roma", "active": True}},
                    ]
                ),
            ),
            patch(
                "app.api.v1.firefly.firefly_client.get_all_expense_accounts",
                AsyncMock(
                    return_value=[
                        {"id": "101", "attributes": {"name": "Conad Via Roma", "active": True}},
                        {"id": "102", "attributes": {"name": "Penny Market", "active": True}},
                    ]
                ),
            ),
        ):
            # Autocomplete search filters out inactive and sorts alphabetically
            search_res = self.client.get(
                "/api/v1/firefly/expense-accounts/search?query=Conad"
            )
            self.assertEqual(search_res.status_code, 200)
            items = search_res.json()
            self.assertEqual(len(items), 2)  # Inactive id 103 filtered out
            self.assertEqual(items[0]["name"], "Conad Via Roma")
            self.assertEqual(items[1]["name"], "Penny Market")

            # Autocomplete with empty query returns empty list without upstream sweeps
            empty_res = self.client.get(
                "/api/v1/firefly/expense-accounts/search?query="
            )
            self.assertEqual(empty_res.status_code, 200)
            empty_items = empty_res.json()
            self.assertEqual(len(empty_items), 0)

            # Full directory
            list_res = self.client.get("/api/v1/firefly/expense-accounts")
            self.assertEqual(list_res.status_code, 200)
            accounts = list_res.json()
            self.assertEqual(len(accounts), 2)
            conad = next(a for a in accounts if a["id"] == 101)
            self.assertEqual(conad["company_name"], "Conad")


class LegacyDatabaseMigrationTests(unittest.TestCase):
    def test_pre_workbench_db_upgrades_non_destructively(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "legacy.db"
            legacy_engine = create_engine(
                f"sqlite:///{db_path}", poolclass=pool.NullPool
            )

            backend_dir = Path(__file__).resolve().parents[1]
            cfg = alembic.config.Config(str(backend_dir / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_dir / "migrations"))
            cfg.set_main_option(
                "sqlalchemy.url", legacy_engine.url.render_as_string(hide_password=False)
            )
            # Create baseline schema (0001) and remove alembic_version to simulate pre-Alembic DB
            command.upgrade(cfg, "0001_pre_workbench_baseline")
            with legacy_engine.begin() as conn:
                conn.execute(text("DROP TABLE alembic_version"))
                conn.execute(
                    text(
                        "INSERT INTO company (id, name, created_at) VALUES (1, 'Lidl', '2026-01-01 00:00:00')"
                    )
                )
                conn.execute(
                    text(
                        "INSERT INTO store (id, name, company_id, firefly_account_id, created_at) VALUES (1, 'Lidl North', 1, 99, '2026-01-01 00:00:00')"
                    )
                )
                conn.execute(
                    text(
                        "INSERT INTO product (id, name, default_unit, package_size, created_at) VALUES (1, 'Milk', 'l', 1.0, '2026-01-01 00:00:00')"
                    )
                )
                conn.execute(
                    text(
                        "INSERT INTO receipt (id, store_id, purchase_date, total_amount, created_at) VALUES (1, 1, '2026-01-02', 1.50, '2026-01-02 00:00:00')"
                    )
                )
                conn.execute(
                    text(
                        "INSERT INTO receiptitem (id, receipt_id, product_id, quantity, unit, regular_price, paid_price, is_discount, line_total) "
                        "VALUES (1, 1, 1, 1.0, 'l', 1.50, 1.50, 0, 1.50)"
                    )
                )

            run_db_migrations(legacy_engine)

            insp = inspect(legacy_engine)
            self.assertTrue(insp.has_table("alembic_version"))
            self.assertTrue(insp.has_table("companyaccountlink"))
            self.assertFalse(insp.has_table("store"))
            receipt_cols = {c["name"] for c in insp.get_columns("receipt")}
            self.assertIn("firefly_account_id", receipt_cols)
            self.assertNotIn("store_id", receipt_cols)
            self.assertIn("basket_discount", receipt_cols)
            self.assertIn("firefly_voucher_transaction_id", receipt_cols)
            self.assertIn("purchase_time", receipt_cols)
            self.assertIn("group_title", receipt_cols)
            item_cols = {c["name"]: c for c in insp.get_columns("receiptitem")}
            self.assertTrue(item_cols["regular_price"]["nullable"])
            self.assertIn("package_size", item_cols)

            with Session(legacy_engine) as s:
                row = s.get(Receipt, 1)
                self.assertIsNotNone(row)
                self.assertEqual(row.total_amount, 1.50)
                self.assertEqual(row.firefly_account_id, 99)
                self.assertEqual(row.payment_mode, "single")
                self.assertEqual(row.basket_discount, 0.0)
                self.assertIsNone(row.purchase_time)

            legacy_engine.dispose()


if __name__ == "__main__":
    unittest.main()

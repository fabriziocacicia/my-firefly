import asyncio
from datetime import date
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import AccountMetadata, AccountRole
from app.models.company import Company
from app.models.firefly_cache import FireflySyncedSplit
from app.models.music_order import MusicOrder, MusicOrderTrack
from app.models.price import PriceRecord
from app.models.product import Product
from app.services.firefly_deletions import FireflyDeletions, mirror_firefly_deletions
from app.services.refund_accounts import read_sync_journals


class MusicStoreClassificationAndSchemaTests(unittest.TestCase):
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

    def test_music_store_metadata_persists_normalized_provider_and_clears_other_fields(self):
        with Session(self.engine) as session:
            comp = Company(name="OldChain", business_types=["Supermarket"])
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id

        # Seed as chain first
        self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={"role": "chain", "company_id": comp_id, "business_types": ["Local"]},
        )

        # Reclassify as music_store with uppercase + whitespace provider
        res = self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={
                "role": "music_store",
                "music_store_provider": " Beatport ",
                "category": "Music",
                "business_types": ["Ignored"],
                "company_id": comp_id,
            },
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["role"], "music_store")
        self.assertEqual(data["music_store_provider"], "beatport")
        self.assertIsNone(data["category"])
        self.assertEqual(data["business_types"], [])
        self.assertIsNone(data["company_id"])

    def test_music_store_metadata_rejects_missing_or_invalid_provider(self):
        for bad_provider in (None, "", "   ", "spotify"):
            res = self.client.put(
                "/api/v1/accounts/6291812/metadata",
                json={"role": "music_store", "music_store_provider": bad_provider},
            )
            self.assertEqual(res.status_code, 400)

    def test_reclassifying_from_music_store_clears_provider(self):
        res = self.client.put(
            "/api/v1/accounts/6291815/metadata",
            json={"role": "music_store", "music_store_provider": "qobuz"},
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["music_store_provider"], "qobuz")

        for target_role in ("ecommerce", "unclassified"):
            self.client.put(
                "/api/v1/accounts/6291815/metadata",
                json={"role": "music_store", "music_store_provider": "qobuz"},
            )
            res2 = self.client.put(
                "/api/v1/accounts/6291815/metadata",
                json={"role": target_role, "category": "Digital" if target_role == "ecommerce" else None},
            )
            self.assertEqual(res2.status_code, 200)
            self.assertIsNone(res2.json()["music_store_provider"])

    def test_music_store_provider_enforces_one_to_one_uniqueness_and_releases_on_reclassify(self):
        # Assign beatport to account #6291814
        r1 = self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={"role": "music_store", "music_store_provider": "beatport"},
        )
        self.assertEqual(r1.status_code, 200)

        # Re-saving same account with beatport succeeds
        r_self = self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={"role": "music_store", "music_store_provider": "beatport", "notes": "Updated"},
        )
        self.assertEqual(r_self.status_code, 200)

        # Assigning beatport to a second account fails with 409 Conflict
        r_dup = self.client.put(
            "/api/v1/accounts/9999/metadata",
            json={"role": "music_store", "music_store_provider": "beatport"},
        )
        self.assertEqual(r_dup.status_code, 409)
        self.assertIn("beatport", r_dup.json()["detail"].lower())

        # Multiple non-music-store accounts with NULL provider still succeed
        r_null = self.client.put(
            "/api/v1/accounts/9999/metadata",
            json={"role": "unclassified"},
        )
        self.assertEqual(r_null.status_code, 200)

        # Reclassifying #6291814 away from music_store releases beatport for #9999
        r_release = self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={"role": "unclassified"},
        )
        self.assertEqual(r_release.status_code, 200)
        r_claim = self.client.put(
            "/api/v1/accounts/9999/metadata",
            json={"role": "music_store", "music_store_provider": "beatport"},
        )
        self.assertEqual(r_claim.status_code, 200)
        self.assertEqual(r_claim.json()["music_store_provider"], "beatport")

    @patch("app.api.v1.firefly.firefly_client.get_expense_account")
    @patch("app.api.v1.firefly.firefly_client.get_all_expense_accounts")
    def test_firefly_expense_accounts_include_music_store_provider(
        self, mock_get_all, mock_get_one
    ):
        mock_get_all.return_value = [
            {"id": "6291814", "attributes": {"name": "Beatport", "active": True}},
            {"id": "6291813", "attributes": {"name": "Bandcamp", "active": True}},
            {"id": "10", "attributes": {"name": "Amazon", "active": True}},
        ]
        mock_get_one.return_value = {
            "id": "6291814",
            "attributes": {"name": "Beatport", "active": True},
        }

        self.client.put(
            "/api/v1/accounts/6291814/metadata",
            json={"role": "music_store", "music_store_provider": "beatport"},
        )
        self.client.put(
            "/api/v1/accounts/6291813/metadata",
            json={"role": "music_store", "music_store_provider": "bandcamp"},
        )
        self.client.put(
            "/api/v1/accounts/10/metadata",
            json={"role": "ecommerce", "category": "General"},
        )

        list_res = self.client.get("/api/v1/firefly/expense-accounts")
        self.assertEqual(list_res.status_code, 200)
        by_id = {item["id"]: item for item in list_res.json()}
        self.assertEqual(by_id[6291814]["role"], "music_store")
        self.assertEqual(by_id[6291814]["music_store_provider"], "beatport")
        self.assertEqual(by_id[6291813]["music_store_provider"], "bandcamp")
        self.assertIsNone(by_id[10]["music_store_provider"])

        single_res = self.client.get("/api/v1/firefly/expense-accounts/6291814")
        self.assertEqual(single_res.status_code, 200)
        self.assertEqual(single_res.json()["role"], "music_store")
        self.assertEqual(single_res.json()["music_store_provider"], "beatport")

    def test_categories_endpoint_excludes_music_store_accounts(self):
        with Session(self.engine) as session:
            session.add(
                AccountMetadata(
                    firefly_account_id=6291814,
                    role=AccountRole.MUSIC_STORE,
                    music_store_provider="beatport",
                    category="Music",
                )
            )
            session.add(
                AccountMetadata(
                    firefly_account_id=99,
                    role=AccountRole.ECOMMERCE,
                    category="Electronics",
                )
            )
            session.commit()

        res = self.client.get("/api/v1/categories")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), ["Electronics"])

    def test_music_order_unique_firefly_id_and_cascade_delete(self):
        with Session(self.engine) as session:
            order = MusicOrder(
                firefly_transaction_id=3777,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 1),
                purchase_time="01:03",
                group_title="Acquisto tracce",
                total_cents=366,
                external_order_id="62683259",
                origin="companion",
            )
            session.add(order)
            session.commit()
            session.refresh(order)

            track1 = MusicOrderTrack(
                music_order_id=order.id,
                transaction_journal_id=6614,
                position=0,
                track_name="Gabe, Eddy M, Mc Th - Naquele Pique",
                amount_cents=183,
            )
            track2 = MusicOrderTrack(
                music_order_id=order.id,
                transaction_journal_id=6613,
                position=1,
                track_name="Paul Kalkbrenner - No Goodbye",
                amount_cents=183,
            )
            session.add_all([track1, track2])
            session.commit()

            # Duplicate firefly_transaction_id must fail
            dup = MusicOrder(
                firefly_transaction_id=3777,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 1),
                total_cents=366,
            )
            session.add(dup)
            with self.assertRaises(IntegrityError):
                session.commit()
            session.rollback()

            # Deleting parent order cascades to tracks
            persisted_order = session.exec(
                select(MusicOrder).where(MusicOrder.firefly_transaction_id == 3777)
            ).one()
            session.delete(persisted_order)
            session.commit()

            remaining_tracks = session.exec(select(MusicOrderTrack)).all()
            self.assertEqual(remaining_tracks, [])


class MusicOrdersApiTests(unittest.TestCase):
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

        with Session(self.engine) as session:
            session.add_all(
                [
                    AccountMetadata(
                        firefly_account_id=6291814,
                        role=AccountRole.MUSIC_STORE,
                        music_store_provider="beatport",
                    ),
                    AccountMetadata(
                        firefly_account_id=6291812,
                        role=AccountRole.MUSIC_STORE,
                        music_store_provider="traxsource",
                    ),
                    AccountMetadata(
                        firefly_account_id=6291815,
                        role=AccountRole.MUSIC_STORE,
                        music_store_provider="qobuz",
                    ),
                    AccountMetadata(
                        firefly_account_id=6291813,
                        role=AccountRole.MUSIC_STORE,
                        music_store_provider="bandcamp",
                    ),
                    AccountMetadata(
                        firefly_account_id=10,
                        role=AccountRole.ECOMMERCE,
                        category="Electronics",
                    ),
                ]
            )
            session.commit()

    def tearDown(self):
        app.dependency_overrides.clear()
        SQLModel.metadata.drop_all(self.engine)
        self.engine.dispose()

    @patch("app.services.music_orders.firefly_client.resolve_expense_account_names")
    def test_list_music_stores_returns_sorted_configured_stores_and_hints(self, mock_resolve):
        mock_resolve.return_value = {
            6291814: "Beatport",
            6291812: "Traxsource",
            6291815: "Qobuz",
            6291813: "Bandcamp",
        }
        res = self.client.get("/api/v1/music-orders/stores")
        self.assertEqual(res.status_code, 200)
        stores = res.json()
        self.assertEqual([s["name"] for s in stores], ["Bandcamp", "Beatport", "Qobuz", "Traxsource"])
        by_provider = {s["provider"]: s for s in stores}
        self.assertTrue(by_provider["beatport"]["supports_bulk_import"])
        self.assertTrue(by_provider["traxsource"]["supports_bulk_import"])
        self.assertFalse(by_provider["qobuz"]["supports_bulk_import"])
        self.assertFalse(by_provider["bandcamp"]["supports_bulk_import"])
        self.assertTrue(all(bool(s["import_hint"]) for s in stores))

    def test_parse_receipt_endpoint_for_beatport_traxsource_duplicates_and_errors(self):
        beatport_text = (
            "Invoice Number: #55443322\n"
            "Purchase Date: 11/01/2026 12:03:36 AM\n"
            "Tracks\n"
            "111\nTrack One\nArtist One\nFLAC\n€1.50\n"
            "222\nTrack Two\nArtist Two\nFLAC\n€1.50\n"
            "Subtotal\n€3.00\nTotal\n€3.66\n"
        )
        res = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814", "raw_text": beatport_text},
        )
        self.assertEqual(res.status_code, 200)
        parsed = res.json()
        self.assertEqual(parsed["provider"], "beatport")
        self.assertEqual(parsed["purchase_date"], "2026-11-01")
        self.assertEqual(parsed["purchase_time"], "01:03")
        self.assertEqual(parsed["external_order_id"], "55443322")
        self.assertEqual(parsed["group_title"], "Acquisto tracce")
        self.assertEqual(parsed["total_cents"], 366)
        self.assertIsNone(parsed["duplicate_warning"])
        self.assertEqual(len(parsed["tracks"]), 2)

        # Single-track Traxsource .rtf upload -> group_title is None
        rtf_bytes = (
            r"""{\rtf1\ansi\ansicpg1252
Order Number: txn_single01\
Purchased on: Nov 17th, 2026\
Single EP\
DJ Solo - Alone (Mix) - Indie Label\
$2.00\
Total (EUR): \'802.20\
}"""
        ).encode("ascii")
        res_rtf = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291812"},
            files={"file": ("receipt.rtf", rtf_bytes, "application/rtf")},
        )
        self.assertEqual(res_rtf.status_code, 200)
        parsed_rtf = res_rtf.json()
        self.assertEqual(parsed_rtf["provider"], "traxsource")
        self.assertIsNone(parsed_rtf["group_title"])
        self.assertEqual(parsed_rtf["total_cents"], 220)
        self.assertEqual(parsed_rtf["tracks"][0]["track_name"], "DJ Solo - Alone (Mix)")

        # Duplicate warning check (by external_order_id and by store/date/total)
        with Session(self.engine) as session:
            session.add(
                MusicOrder(
                    firefly_transaction_id=9001,
                    store_account_id=6291814,
                    store_provider="beatport",
                    purchase_date=date(2026, 11, 1),
                    total_cents=366,
                    external_order_id="55443322",
                )
            )
            session.commit()

        dup_res = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814", "raw_text": beatport_text},
        )
        self.assertEqual(dup_res.status_code, 200)
        self.assertIsNotNone(dup_res.json()["duplicate_warning"])

        # Reject Qobuz/Bandcamp and non-music stores with 400
        for bad_store in ("6291815", "6291813", "10"):
            err = self.client.post(
                "/api/v1/music-orders/parse",
                data={"store_account_id": bad_store, "raw_text": beatport_text},
            )
            self.assertEqual(err.status_code, 400)

        # Reject garbage text with 422
        bad_text = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814", "raw_text": "not a receipt"},
        )
        self.assertEqual(bad_text.status_code, 422)

    @patch("app.services.music_orders.firefly_client.resolve_expense_account_names")
    @patch("app.services.music_orders.firefly_client.create_transaction")
    def test_create_single_track_album_and_multi_track_orders(self, mock_create, mock_resolve):
        mock_resolve.return_value = {
            6291813: "Bandcamp",
            6291814: "Beatport",
        }
        mock_create.side_effect = [
            {
                "data": {
                    "id": "4101",
                    "attributes": {
                        "transactions": [
                            {"transaction_journal_id": "7101", "source_name": "Trade Republic"}
                        ]
                    },
                }
            },
            {
                "data": {
                    "id": "4102",
                    "attributes": {
                        "transactions": [
                            {"transaction_journal_id": "7102", "source_name": "Revolut"}
                        ]
                    },
                }
            },
            {
                "data": {
                    "id": "4103",
                    "attributes": {
                        "transactions": [
                            {"transaction_journal_id": "7103", "source_name": "Trade Republic"},
                            {"transaction_journal_id": "7104", "source_name": "Trade Republic"},
                        ]
                    },
                }
            },
        ]

        # 1. Single track order omits group_title in Firefly payload
        res_single = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291813,
                "source_account_id": 217,
                "purchase_date": "2026-10-13",
                "purchase_time": "16:43",
                "tracks": [
                    {
                        "track_name": "Adam Ten, Mita Gami - Million Pieces",
                        "item_kind": "track",
                        "amount_cents": 244,
                    }
                ],
            },
        )
        self.assertEqual(res_single.status_code, 201)
        payload1 = mock_create.call_args_list[0].args[0]
        self.assertNotIn("group_title", payload1)
        self.assertEqual(len(payload1["transactions"]), 1)
        split1 = payload1["transactions"][0]
        self.assertEqual(split1["type"], "withdrawal")
        self.assertEqual(split1["amount"], "2.44")
        self.assertEqual(split1["description"], "Acquisto Traccia: Adam Ten, Mita Gami - Million Pieces")
        self.assertEqual(split1["category_name"], "Music")
        self.assertEqual(split1["tags"], ["DJ", "Track"])
        self.assertEqual(split1["source_id"], "217")
        self.assertEqual(split1["destination_id"], "6291813")
        self.assertTrue(split1["date"].startswith("2026-10-13T16:43:00+02:00"))
        self.assertNotIn("foreign_amount", split1)

        body1 = res_single.json()
        self.assertEqual(body1["firefly_transaction_id"], 4101)
        self.assertIsNone(body1["group_title"])
        self.assertEqual(body1["origin"], "companion")
        self.assertEqual(body1["store_name"], "Bandcamp")
        self.assertEqual(body1["tracks"][0]["transaction_journal_id"], 7101)

        # 2. Single album item uses "Acquisto Album: "
        res_album = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291813,
                "source_account_id": 218,
                "purchase_date": "2026-10-07",
                "tracks": [
                    {
                        "track_name": "AAT - Get Funky HT #010",
                        "item_kind": "album",
                        "amount_cents": 293,
                    }
                ],
            },
        )
        self.assertEqual(res_album.status_code, 201)
        payload2 = mock_create.call_args_list[1].args[0]
        self.assertEqual(payload2["transactions"][0]["description"], "Acquisto Album: AAT - Get Funky HT #010")

        # 3. Multi-track order defaults group_title to "Acquisto tracce"
        res_multi = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "purchase_time": "01:03",
                "external_order_id": "62683259",
                "tracks": [
                    {"track_name": "Artist A - Track A", "audio_format": "FLAC", "amount_cents": 183},
                    {"track_name": "Artist B - Track B", "audio_format": "FLAC", "amount_cents": 183},
                ],
            },
        )
        self.assertEqual(res_multi.status_code, 201)
        payload3 = mock_create.call_args_list[2].args[0]
        self.assertEqual(payload3["group_title"], "Acquisto tracce")
        self.assertEqual(len(payload3["transactions"]), 2)
        self.assertEqual(res_multi.json()["total_cents"], 366)

    def test_create_music_order_validation_errors(self):
        # Empty tracks -> 422
        r1 = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "tracks": [],
            },
        )
        self.assertEqual(r1.status_code, 422)

        # Non-positive amount -> 422
        r2 = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "tracks": [{"track_name": "Track", "amount_cents": 0}],
            },
        )
        self.assertEqual(r2.status_code, 422)

        # Blank track_name -> 422
        r3 = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "tracks": [{"track_name": "   ", "amount_cents": 150}],
            },
        )
        self.assertEqual(r3.status_code, 422)

        # Invalid purchase_time -> 422
        r4 = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "purchase_time": "25:99",
                "tracks": [{"track_name": "Track", "amount_cents": 150}],
            },
        )
        self.assertEqual(r4.status_code, 422)

        # Non-music-store account -> 400
        r5 = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 10,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "tracks": [{"track_name": "Track", "amount_cents": 150}],
            },
        )
        self.assertEqual(r5.status_code, 400)

    @patch("app.services.music_orders.firefly_client.resolve_expense_account_names")
    def test_list_and_patch_music_orders(self, mock_resolve):
        mock_resolve.return_value = {6291814: "Beatport", 6291815: "Qobuz"}
        with Session(self.engine) as session:
            o1 = MusicOrder(
                firefly_transaction_id=5001,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 1),
                purchase_time="01:03",
                group_title="Acquisto tracce",
                total_cents=366,
                origin="companion",
            )
            o2 = MusicOrder(
                firefly_transaction_id=5002,
                store_account_id=6291815,
                store_provider="qobuz",
                purchase_date=date(2026, 10, 10),
                total_cents=198,
                origin="firefly_import",
                is_excluded=True,
            )
            session.add_all([o1, o2])
            session.commit()
            session.refresh(o1)
            session.refresh(o2)
            session.add_all(
                [
                    MusicOrderTrack(music_order_id=o1.id, position=0, track_name="A - B", amount_cents=183),
                    MusicOrderTrack(music_order_id=o1.id, position=1, track_name="C - D", amount_cents=183),
                    MusicOrderTrack(music_order_id=o2.id, position=0, track_name="E - F", amount_cents=198),
                ]
            )
            session.commit()
            o1_id, o2_id = o1.id, o2.id

        # List all (newest first)
        res_all = self.client.get("/api/v1/music-orders")
        self.assertEqual(res_all.status_code, 200)
        orders = res_all.json()
        self.assertEqual([o["id"] for o in orders], [o1_id, o2_id])
        self.assertEqual(len(orders[0]["tracks"]), 2)

        # Filter by provider & exclude excluded
        res_filtered = self.client.get("/api/v1/music-orders?include_excluded=false")
        self.assertEqual(res_filtered.status_code, 200)
        self.assertEqual([o["id"] for o in res_filtered.json()], [o1_id])

        res_qobuz = self.client.get("/api/v1/music-orders?provider=qobuz")
        self.assertEqual(res_qobuz.status_code, 200)
        self.assertEqual([o["id"] for o in res_qobuz.json()], [o2_id])

        # Patch is_excluded & notes
        patch_res = self.client.patch(
            f"/api/v1/music-orders/{o2_id}",
            json={"is_excluded": False, "notes": "Included again"},
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertFalse(patch_res.json()["is_excluded"])
        self.assertEqual(patch_res.json()["notes"], "Included again")

        # Omitting notes preserves existing notes
        patch_omit = self.client.patch(
            f"/api/v1/music-orders/{o2_id}",
            json={"is_excluded": True},
        )
        self.assertEqual(patch_omit.status_code, 200)
        self.assertEqual(patch_omit.json()["notes"], "Included again")

        # Sending notes: null clears notes
        patch_clear = self.client.patch(
            f"/api/v1/music-orders/{o2_id}",
            json={"notes": None},
        )
        self.assertEqual(patch_clear.status_code, 200)
        self.assertIsNone(patch_clear.json()["notes"])

        # 404 on unknown order
        self.assertEqual(
            self.client.patch("/api/v1/music-orders/999999", json={"is_excluded": True}).status_code,
            404,
        )

    @patch("app.services.music_orders.firefly_client.update_transaction")
    @patch("app.services.music_orders.firefly_client.create_transaction")
    @patch("app.services.music_orders.firefly_client.resolve_expense_account_names")
    @patch("app.services.music_orders.firefly_client.get_all_transactions_for_account")
    def test_historical_sync_imports_idempotently_without_mutating_firefly(
        self, mock_get_txs, mock_resolve, mock_create, mock_update
    ):
        mock_resolve.return_value = {
            6291814: "Beatport",
            6291813: "Bandcamp",
            6291812: "Traxsource",
            6291815: "Qobuz",
        }
        # Pre-seed an existing companion order (4101) that sync must never overwrite
        with Session(self.engine) as session:
            comp_order = MusicOrder(
                firefly_transaction_id=4101,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 2),
                total_cents=200,
                origin="companion",
            )
            session.add(comp_order)
            session.commit()
            session.refresh(comp_order)
            session.add(
                MusicOrderTrack(
                    music_order_id=comp_order.id,
                    position=0,
                    track_name="Companion Kept Track",
                    amount_cents=200,
                )
            )
            session.commit()

        async def get_txs_for_account(account_id: int):
            if account_id == 6291814:  # Beatport
                return [
                    {
                        "id": "3777",
                        "attributes": {
                            "group_title": "Acquisto tracce",
                            "transactions": [
                                {
                                    "transaction_journal_id": "6614",
                                    "type": "withdrawal",
                                    "date": "2026-11-01T01:03:00+01:00",
                                    "amount": "1.83",
                                    "description": "Acquisto Traccia: Gabe - Naquele Pique",
                                    "source_id": "217",
                                    "source_name": "Trade Republic",
                                    "destination_id": "6291814",
                                    "category_name": "Music",
                                    "tags": ["DJ", "Track"],
                                },
                                {
                                    "transaction_journal_id": "6613",
                                    "type": "withdrawal",
                                    "date": "2026-11-01T01:03:00+01:00",
                                    "amount": "1.83",
                                    "description": "Acquisto Traccia: Paul Kalkbrenner - No Goodbye",
                                    "source_id": "217",
                                    "source_name": "Trade Republic",
                                    "destination_id": "6291814",
                                    "category_name": "",
                                    "tags": ["DJ", "Track"],
                                },
                            ],
                        },
                    },
                    {
                        "id": "3999",
                        "attributes": {
                            "group_title": "WAV Upgrade",
                            "transactions": [
                                {
                                    "transaction_journal_id": "6999",
                                    "type": "withdrawal",
                                    "date": "2026-11-01T02:00:00+01:00",
                                    "amount": "0.75",
                                    "description": "WAV Upgrade Fee",
                                    "source_id": "217",
                                    "source_name": "Trade Republic",
                                    "destination_id": "6291814",
                                    "category_name": "Music",
                                    "tags": ["DJ", "Upgrade"],
                                }
                            ],
                        },
                    },
                    {
                        "id": "4101",
                        "attributes": {
                            "group_title": None,
                            "transactions": [
                                {
                                    "transaction_journal_id": "7101",
                                    "type": "withdrawal",
                                    "date": "2026-11-02T12:00:00+01:00",
                                    "amount": "2.00",
                                    "description": "Acquisto Traccia: Firefly Copy",
                                    "source_id": "217",
                                    "source_name": "Trade Republic",
                                    "destination_id": "6291814",
                                    "category_name": "Music",
                                    "tags": ["DJ", "Track"],
                                }
                            ],
                        },
                    },
                ]
            if account_id == 6291813:  # Bandcamp
                return [
                    {
                        "id": "3664",
                        "attributes": {
                            "group_title": None,
                            "transactions": [
                                {
                                    "transaction_journal_id": "6400",
                                    "type": "withdrawal",
                                    "date": "2026-10-07T00:18:00+02:00",
                                    "amount": "2.93",
                                    "description": "Acquisto Album: Get Funky HT #010, by AAT",
                                    "source_id": "217",
                                    "source_name": "Trade Republic",
                                    "destination_id": "6291813",
                                    "category_name": "Music",
                                    "tags": ["dj", "track"],
                                }
                            ],
                        },
                    }
                ]
            return []

        mock_get_txs.side_effect = get_txs_for_account

        res = self.client.post("/api/v1/music-orders/sync")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.json(),
            {
                "stores_scanned": 4,
                "created": 2,
                "updated": 0,
                "unchanged": 1,
                "skipped_non_track": 1,
            },
        )
        mock_create.assert_not_called()
        mock_update.assert_not_called()

        orders = {o["firefly_transaction_id"]: o for o in self.client.get("/api/v1/music-orders").json()}
        self.assertEqual(set(orders.keys()), {3777, 3664, 4101})

        # Beatport #3777 imported with both tracks even though one split lacked category_name
        bp = orders[3777]
        self.assertEqual(bp["origin"], "firefly_import")
        self.assertEqual(bp["total_cents"], 366)
        self.assertEqual(bp["purchase_time"], "01:03")
        self.assertEqual([t["track_name"] for t in bp["tracks"]], [
            "Gabe - Naquele Pique",
            "Paul Kalkbrenner - No Goodbye",
        ])

        # Bandcamp #3664 imported with item_kind="album"
        bc = orders[3664]
        self.assertEqual(bc["tracks"][0]["item_kind"], "album")
        self.assertEqual(bc["tracks"][0]["track_name"], "Get Funky HT #010, by AAT")

        # Companion #4101 kept intact
        self.assertEqual(orders[4101]["tracks"][0]["track_name"], "Companion Kept Track")

        # Toggle is_excluded and notes on #3664, then re-run sync -> idempotent & preserves local edits
        self.client.patch(
            f"/api/v1/music-orders/{bc['id']}",
            json={"is_excluded": True, "notes": "Full EP"},
        )
        res2 = self.client.post("/api/v1/music-orders/sync")
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["created"], 0)
        self.assertEqual(res2.json()["updated"], 0)
        self.assertEqual(res2.json()["unchanged"], 3)

        orders2 = {o["firefly_transaction_id"]: o for o in self.client.get("/api/v1/music-orders").json()}
        self.assertTrue(orders2[3664]["is_excluded"])
        self.assertEqual(orders2[3664]["notes"], "Full EP")

    def test_music_store_splits_are_excluded_from_grocery_backlog_and_attention(self):
        with Session(self.engine) as session:
            prod = Product(name="Milk", sale_mode="packaged", pack_count=1, unit_size=1.0, default_unit="l", package_size=1.0)
            session.add(prod)
            session.commit()
            session.refresh(prod)

            session.add_all(
                [
                    FireflySyncedSplit(
                        transaction_journal_id=8001,
                        firefly_transaction_id=801,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 1),
                        amount_cents=183,
                        description="Acquisto Traccia: Beatport Track",
                        normalized_description="acquisto traccia: beatport track",
                        firefly_expense_account_id=6291814,
                        firefly_expense_account_name="Beatport",
                        firefly_category_name="Music",
                    ),
                    FireflySyncedSplit(
                        transaction_journal_id=8002,
                        firefly_transaction_id=802,
                        tx_type="withdrawal",
                        tx_date=date(2026, 11, 1),
                        amount_cents=250,
                        description="Fresh Milk 1L",
                        normalized_description="fresh milk 1l",
                        firefly_expense_account_id=50,
                        firefly_expense_account_name="Conad",
                        firefly_category_name="Groceries",
                    ),
                    PriceRecord(
                        product_id=prod.id,
                        firefly_account_id=6291814,
                        recorded_date=date(2026, 11, 1),
                        regular_price=1.83,
                        paid_price=1.83,
                        source_type="firefly_sync",
                        firefly_transaction_id=801,
                        transaction_journal_id=8001,
                        verification_status="missing",
                    ),
                    PriceRecord(
                        product_id=prod.id,
                        firefly_account_id=50,
                        recorded_date=date(2026, 11, 1),
                        regular_price=2.50,
                        paid_price=2.50,
                        source_type="firefly_sync",
                        firefly_transaction_id=802,
                        transaction_journal_id=8002,
                        verification_status="missing",
                    ),
                ]
            )
            session.commit()

        backlog = self.client.get("/api/v1/firefly-sync/backlog").json()
        self.assertEqual(backlog["total_unassociated"], 1)
        self.assertEqual([g["sample_description"] for g in backlog["groups"]], ["Fresh Milk 1L"])

        splits = self.client.get(
            "/api/v1/firefly-sync/backlog/splits",
            params={"normalized_description": "acquisto traccia: beatport track", "category_name": "Music"},
        ).json()
        self.assertEqual(splits["chains"], [])
        self.assertEqual(splits["unchained_stores"], [])

        attention = self.client.get("/api/v1/firefly-sync/backlog/attention").json()
        self.assertEqual(attention["missing_count"], 1)
        self.assertEqual([item["firefly_account_id"] for item in attention["items"]], [50])

        status = self.client.get("/api/v1/firefly-sync/status").json()
        self.assertEqual(status["unassociated_count"], 1)
        self.assertEqual(status["needs_attention_count"], 1)

    def test_mirror_firefly_deletions_removes_deleted_music_orders(self):
        with Session(self.engine) as session:
            o1 = MusicOrder(
                firefly_transaction_id=7777,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 1),
                total_cents=183,
            )
            o2 = MusicOrder(
                firefly_transaction_id=7778,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 2),
                total_cents=183,
            )
            session.add_all([o1, o2])
            session.commit()
            session.refresh(o1)
            session.refresh(o2)
            session.add_all(
                [
                    MusicOrderTrack(music_order_id=o1.id, transaction_journal_id=9001, position=0, track_name="Del", amount_cents=183),
                    MusicOrderTrack(music_order_id=o2.id, transaction_journal_id=9002, position=0, track_name="Keep", amount_cents=183),
                ]
            )
            session.commit()

            mirror_firefly_deletions(session, FireflyDeletions(groups={7777}, journals={9001}))
            session.commit()

            remaining_orders = session.exec(select(MusicOrder)).all()
            remaining_tracks = session.exec(select(MusicOrderTrack)).all()
            self.assertEqual([o.firefly_transaction_id for o in remaining_orders], [7778])
            self.assertEqual([t.track_name for t in remaining_tracks], ["Keep"])

    def test_full_sync_read_detects_deleted_uncached_music_order(self):
        with Session(self.engine) as session:
            order = MusicOrder(
                firefly_transaction_id=9123,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 5),
                total_cents=183,
            )
            session.add(order)
            session.commit()

            mock_client = MagicMock()
            mock_client.get_all_transactions = AsyncMock(return_value=[])
            mock_client.get_all_complete_transactions_for_account = AsyncMock(return_value=[])
            mock_client.get_transaction_by_id = AsyncMock(return_value=None)

            _, deleted = asyncio.run(
                read_sync_journals(
                    mock_client,
                    session,
                    full=True,
                    start=None,
                    cursor=None,
                    mappings=[],
                )
            )
            self.assertIn(9123, deleted.groups)
            mirror_firefly_deletions(session, deleted)
            session.commit()
            self.assertEqual(session.exec(select(MusicOrder)).all(), [])

    def test_parse_endpoint_enforces_extension_and_size_limits(self):
        bad_ext = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814"},
            files={"file": ("receipt.pdf", b"%PDF-1.4", "application/pdf")},
        )
        self.assertEqual(bad_ext.status_code, 400)

        oversized_file = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814"},
            files={"file": ("huge.txt", b"x" * (2 * 1024 * 1024 + 5), "text/plain")},
        )
        self.assertEqual(oversized_file.status_code, 413)

        oversized_text = self.client.post(
            "/api/v1/music-orders/parse",
            data={"store_account_id": "6291814", "raw_text": "a" * 500_005},
        )
        self.assertEqual(oversized_text.status_code, 413)

    @patch("app.services.music_orders.firefly_client.create_transaction")
    def test_create_multi_track_with_empty_group_title_omits_title_in_both_firefly_and_db(
        self, mock_create
    ):
        mock_create.return_value = {
            "data": {
                "id": "5501",
                "attributes": {
                    "transactions": [
                        {"transaction_journal_id": "550101", "source_name": "Revolut"},
                        {"transaction_journal_id": "550102", "source_name": "Revolut"},
                    ]
                },
            }
        }
        res = self.client.post(
            "/api/v1/music-orders",
            json={
                "store_account_id": 6291814,
                "source_account_id": 217,
                "purchase_date": "2026-11-01",
                "group_title": "",
                "tracks": [
                    {"track_name": "Artist 1 - Track 1", "amount_cents": 150},
                    {"track_name": "Artist 2 - Track 2", "amount_cents": 150},
                ],
            },
        )
        self.assertEqual(res.status_code, 201)
        self.assertIsNone(res.json()["group_title"])
        posted_payload = mock_create.call_args.args[0]
        self.assertNotIn("group_title", posted_payload)

    @patch("app.services.music_orders.firefly_client.resolve_expense_account_names")
    @patch("app.services.music_orders.firefly_client.get_all_transactions_for_account")
    def test_historical_sync_updates_changed_order_and_skips_malformed_amount(
        self, mock_get_txs, mock_resolve
    ):
        with Session(self.engine) as session:
            existing = MusicOrder(
                firefly_transaction_id=6101,
                store_account_id=6291814,
                store_provider="beatport",
                purchase_date=date(2026, 11, 1),
                total_cents=183,
                origin="firefly_import",
            )
            session.add(existing)
            session.commit()
            session.refresh(existing)
            session.add(
                MusicOrderTrack(
                    music_order_id=existing.id,
                    transaction_journal_id=610101,
                    position=0,
                    track_name="Old Name",
                    item_kind="track",
                    amount_cents=183,
                )
            )
            session.commit()

        mock_resolve.return_value = {6291814: "Beatport"}
        beatport_txs = [
            {
                "id": "6101",
                "attributes": {
                    "group_title": None,
                    "transactions": [
                        {
                            "transaction_journal_id": "610101",
                            "type": "withdrawal",
                            "date": "2026-11-01T10:00:00+01:00",
                            "description": "Acquisto Traccia: Updated Name",
                            "amount": "2.00",
                            "source_id": "217",
                            "source_name": "Revolut",
                            "destination_id": "6291814",
                            "tags": ["DJ", "Track"],
                        }
                    ],
                },
            },
            {
                "id": "6102",
                "attributes": {
                    "group_title": None,
                    "transactions": [
                        {
                            "transaction_journal_id": "610201",
                            "type": "withdrawal",
                            "date": "2026-11-02T10:00:00+01:00",
                            "description": "Acquisto Traccia: Bad Amount",
                            "amount": "not-a-number",
                            "source_id": "217",
                            "source_name": "Revolut",
                            "destination_id": "6291814",
                            "tags": ["DJ", "Track"],
                        }
                    ],
                },
            },
        ]
        mock_get_txs.side_effect = lambda account_id: beatport_txs if account_id == 6291814 else []

        res = self.client.post("/api/v1/music-orders/sync")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["updated"], 1)
        orders = self.client.get("/api/v1/music-orders").json()
        self.assertEqual(len(orders), 1)
        self.assertEqual(orders[0]["total_cents"], 200)
        self.assertEqual(orders[0]["tracks"][0]["track_name"], "Updated Name")


if __name__ == "__main__":
    unittest.main()

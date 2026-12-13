from datetime import date
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import AccountMetadata, AccountRole
from app.models.company import Company
from app.models.music_order import MusicOrder, MusicOrderTrack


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


if __name__ == "__main__":
    unittest.main()

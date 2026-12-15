import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.services.refund_accounts import (
    backfill_refund_account_history,
    retry_refund_account_history,
)


class RefundAccountHistoryTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine)
        self.addCleanup(self.engine.dispose)

    async def test_backfill_imports_complete_groups_idempotently_and_preserves_local_links(self):
        with Session(self.engine) as session:
            mapping = RefundAccountMapping(
                liability_account_id=90,
                store_account_id=77,
            )
            existing = FireflySyncedSplit(
                transaction_journal_id=551,
                firefly_transaction_id=55,
                tx_type="withdrawal",
                tx_date=date(2026, 9, 10),
                amount_cents=1250,
                description="Returned item",
                normalized_description="returned item",
                firefly_expense_account_id=20,
                linked_product_id=123,
                is_ignored=True,
            )
            session.add_all([mapping, existing])
            session.commit()

            full_group = {
                "id": "55",
                "attributes": {
                    "transactions": [
                        {
                            "transaction_journal_id": "551",
                            "type": "withdrawal",
                            "date": "2026-09-10T10:00:00+01:00",
                            "amount": "12.50",
                            "description": "Returned item",
                            "source_id": "1",
                            "destination_id": "90",
                            "destination_name": "Refund account",
                            "tags": [],
                        },
                        {
                            "transaction_journal_id": "552",
                            "type": "withdrawal",
                            "date": "2026-09-10T10:00:00+01:00",
                            "amount": "3.00",
                            "description": "Kept item",
                            "source_id": "1",
                            "destination_id": "77",
                            "destination_name": "Store",
                            "tags": ["food"],
                        },
                    ]
                },
            }
            with patch(
                "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
                new=AsyncMock(return_value=[full_group]),
            ) as get_history:
                await backfill_refund_account_history(session, mapping)
                await backfill_refund_account_history(session, mapping)

            rows = session.exec(
                select(FireflySyncedSplit).order_by(FireflySyncedSplit.transaction_journal_id)
            ).all()
            self.assertEqual(len(rows), 2)
            self.assertEqual(get_history.await_count, 2)
            self.assertEqual(rows[0].firefly_source_account_id, 1)
            self.assertEqual(rows[0].firefly_expense_account_id, 90)
            self.assertEqual(rows[0].linked_product_id, 123)
            self.assertTrue(rows[0].is_ignored)
            self.assertEqual(rows[1].firefly_expense_account_id, 77)
            self.assertEqual(rows[1].tags_json, '["food"]')
            self.assertEqual(mapping.history_status, "completed")

    async def test_backfill_failure_does_not_mark_history_complete_or_write_partial_rows(self):
        with Session(self.engine) as session:
            mapping = RefundAccountMapping(
                liability_account_id=90,
                store_account_id=77,
            )
            session.add(mapping)
            session.commit()

            with patch(
                "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
                new=AsyncMock(side_effect=RuntimeError("transaction group 55 was not found")),
            ):
                with self.assertRaisesRegex(RuntimeError, "transaction group 55 was not found"):
                    await backfill_refund_account_history(session, mapping)

            self.assertEqual(
                session.exec(select(FireflySyncedSplit)).all(),
                [],
            )
            self.assertEqual(mapping.history_status, "pending")

    async def test_database_failure_marks_history_failed_after_rolling_back_cache_rows(self):
        with Session(self.engine) as session:
            mapping = RefundAccountMapping(
                liability_account_id=90,
                store_account_id=77,
            )
            session.add(mapping)
            session.commit()

            with patch(
                "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
                new=AsyncMock(
                    return_value=[
                        {
                            "id": "55",
                            "attributes": {
                                "transactions": [
                                    {
                                        "transaction_journal_id": "551",
                                        "type": "withdrawal",
                                        "date": "2026-09-10T10:00:00+01:00",
                                        "amount": "12.50",
                                        "description": "Returned item",
                                        "source_id": "1",
                                        "destination_id": "90",
                                    }
                                ]
                            },
                        }
                    ]
                ),
            ), patch.object(
                session,
                "commit",
                side_effect=[
                    OperationalError("commit", {}, RuntimeError("database unavailable")),
                    None,
                ],
            ):
                result = await retry_refund_account_history(session, mapping)

            self.assertEqual(result.history_status, "failed")
            self.assertIn("database unavailable", result.history_error)
            self.assertEqual(session.exec(select(FireflySyncedSplit)).all(), [])

    async def test_backfill_rechecks_only_cached_groups_missing_from_this_account(self):
        with Session(self.engine) as session:
            mapping = RefundAccountMapping(liability_account_id=90, store_account_id=77)
            session.add(mapping)
            for jid, gid, dest in [(551, 55, 90), (561, 56, 20)]:
                session.add(FireflySyncedSplit(
                    transaction_journal_id=jid, firefly_transaction_id=gid, tx_date=date(2021, 1, 3),
                    amount_cents=500, description="Item", normalized_description="item",
                    firefly_expense_account_id=dest, is_ignored=True,
                ))
            session.commit()
            remote = "app.services.refund_accounts.firefly_client"
            group = {"id": "55", "attributes": {"transactions": [{
                "transaction_journal_id": "551", "type": "withdrawal", "date": "2021-01-03",
                "description": "Item", "amount": "5.00", "source_id": "1", "destination_id": "77",
            }]}}
            with patch(f"{remote}.get_all_complete_transactions_for_account", return_value=[]), patch(
                f"{remote}.get_transaction_by_id", return_value=group
            ) as detail:
                await backfill_refund_account_history(session, mapping)
            rows = {r.transaction_journal_id: r for r in session.exec(select(FireflySyncedSplit))}
            self.assertEqual(rows[551].firefly_expense_account_id, 77)
            self.assertTrue(rows[551].is_ignored)
            detail.assert_awaited_once_with(55)

    async def test_backfill_removes_cached_journals_deleted_in_firefly(self):
        with Session(self.engine) as session:
            mapping = RefundAccountMapping(liability_account_id=90, store_account_id=77)
            session.add(mapping)
            session.add(FireflySyncedSplit(
                transaction_journal_id=571, firefly_transaction_id=57, tx_date=date(2021, 1, 3),
                amount_cents=500, description="Item", normalized_description="item",
                firefly_expense_account_id=90,
            ))
            session.commit()
            remote = "app.services.refund_accounts.firefly_client"
            with patch(f"{remote}.get_all_complete_transactions_for_account", return_value=[]), patch(
                f"{remote}.get_transaction_by_id", return_value=None
            ), self.assertLogs("app.services.firefly_deletions", "WARNING") as logs:
                await backfill_refund_account_history(session, mapping)
            self.assertIn("Removing 1 cached journals deleted in Firefly: [571]", logs.output[0])
            self.assertEqual(session.exec(select(FireflySyncedSplit)).all(), [])
            self.assertEqual(mapping.history_status, "completed")


class RefundAccountPersonMutualExclusionTests(unittest.TestCase):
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

    def test_create_refund_mapping_rejects_liability_linked_to_person(self):
        with Session(self.engine) as session:
            person = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            session.add(person)
            session.commit()
            session.refresh(person)
            session.add(
                PersonAccountLink(
                    firefly_account_id=6291689,
                    person_id=person.id,
                    account_type=PersonAccountType.LIABILITY,
                    currency_code="EUR",
                )
            )
            session.commit()

        async def mock_get_account(account_id: int, expected_type=None):
            if account_id == 6291689 and expected_type == "liabilities":
                return {"id": "6291689", "attributes": {"type": "liabilities", "name": "IOU Martina Puccio"}}
            if account_id == 77 and expected_type == "expense":
                return {"id": "77", "attributes": {"type": "expense", "name": "Amazon"}}
            return None

        with patch("app.api.v1.accounts.firefly_client.get_account_by_id", new=AsyncMock(side_effect=mock_get_account)):
            res = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 6291689, "store_account_id": 77},
            )
            self.assertEqual(res.status_code, 409)
            self.assertIn("person", res.json()["detail"].lower())


if __name__ == "__main__":
    unittest.main()

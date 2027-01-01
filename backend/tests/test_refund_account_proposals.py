import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

import httpx2
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.core.database import get_session
from app.main import app
from app.models.account_metadata import RefundAccountMapping
from app.models.company import Company, CompanyAccountLink
from app.models.firefly_cache import FireflySyncedSplit
from app.models.receipt import Receipt, RetiredReceiptPush
from app.services.firefly import firefly_client

PROPOSALS = "/api/v1/accounts/refund-mappings/proposals"


def liability(account_id, name, active=True):
    return {"id": str(account_id), "attributes": {"name": name, "active": active}}


def store(account_id, name, active=True):
    return {"id": str(account_id), "attributes": {"name": name, "active": active}}


def split(journal_id, group_id, destination_id, day=date(2026, 11, 20)):
    return FireflySyncedSplit(
        transaction_journal_id=journal_id,
        firefly_transaction_id=group_id,
        tx_date=day,
        amount_cents=500,
        description="Item",
        normalized_description="item",
        firefly_expense_account_id=destination_id,
        firefly_source_account_id=1,
    )


class RefundAccountProposalTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(self.engine)

        def override_get_session():
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_session] = override_get_session
        self.client = TestClient(app)

    def tearDown(self):
        app.dependency_overrides.clear()
        SQLModel.metadata.drop_all(self.engine)

    def add(self, *rows):
        with Session(self.engine) as session:
            session.add_all(rows)
            session.commit()

    def snapshot(self):
        with self.engine.connect() as conn:
            return {
                table.name: [tuple(row) for row in conn.execute(table.select())]
                for table in SQLModel.metadata.sorted_tables
            }

    def proposals(self, liabilities, stores):
        """Only the two account lists may be read; any other Firefly request fails the test."""
        with patch.object(
            firefly_client, "get_all_liability_accounts", new=AsyncMock(return_value=liabilities)
        ), patch.object(
            firefly_client, "get_all_expense_accounts", new=AsyncMock(return_value=stores)
        ), patch.object(
            firefly_client, "_get_client", side_effect=AssertionError("unexpected Firefly request")
        ):
            response = self.client.get(PROPOSALS)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_sibling_split_at_a_store_is_evidence_and_nothing_is_written(self):
        self.add(split(1, 100, 501), split(2, 100, 7))
        before = self.snapshot()

        body = self.proposals([liability(501, "Refund Roma")], [store(7, "Esselunga Roma")])

        self.assertEqual(body, [{
            "liability_account_id": 501,
            "candidates": [{
                "store_account_id": 7,
                "basis": "evidence",
                "evidence_count": 1,
                "latest_evidence_date": "2026-11-20",
            }],
            "more_candidates": 0,
        }])
        self.assertEqual(self.snapshot(), before)

    def test_companion_receipt_group_is_evidence_without_other_splits(self):
        self.add(
            Receipt(firefly_account_id=7, firefly_transaction_id=200),
            Receipt(firefly_account_id=7, firefly_transaction_id=210, firefly_voucher_transaction_id=211),
            split(1, 200, 501, date(2026, 11, 2)),
            split(2, 211, 501, date(2026, 11, 9)),
        )

        body = self.proposals([liability(501, "Refund X")], [store(7, "Esselunga Roma")])

        self.assertEqual(body[0]["candidates"], [{
            "store_account_id": 7,
            "basis": "evidence",
            "evidence_count": 2,
            "latest_evidence_date": "2026-11-09",
        }])

    def test_retired_ambiguous_and_storeless_groups_are_not_evidence(self):
        self.add(Receipt(id=1, firefly_account_id=7, firefly_transaction_id=399))
        self.add(
            RetiredReceiptPush(firefly_transaction_id=300, receipt_id=1),
            split(1, 300, 501), split(2, 300, 7),
            split(3, 301, 501), split(4, 301, 7), split(5, 301, 8),
            split(6, 302, 501),
            split(7, 303, 501), split(8, 303, 502),
        )

        body = self.proposals(
            [liability(501, "Refund Atlantide"), liability(502, "Refund Milano")],
            [store(7, "Esselunga Roma"), store(8, "Coop Roma")],
        )

        self.assertEqual(body, [])

    def test_candidates_rank_by_evidence_then_latest_date_then_name_and_cap_at_three(self):
        self.add(
            split(1, 100, 501, date(2026, 10, 1)), split(2, 100, 501, date(2026, 10, 1)), split(3, 100, 7),
            split(4, 101, 501, date(2026, 10, 5)), split(5, 101, 7),
            split(6, 102, 501, date(2026, 10, 3)), split(7, 102, 7),
            split(8, 110, 501, date(2026, 11, 25)), split(9, 110, 8),
            split(10, 120, 501, date(2026, 11, 1)), split(11, 120, 9),
            split(12, 130, 501, date(2026, 11, 1)), split(13, 130, 10),
        )

        body = self.proposals(
            [liability(501, "Refund Roma")],
            [store(7, "Zeta"), store(8, "Gamma"), store(9, "Beta"), store(10, "Alfa")],
        )

        candidates = body[0]["candidates"]
        self.assertEqual([c["store_account_id"] for c in candidates], [7, 8, 10])
        self.assertEqual(candidates[0]["evidence_count"], 3)
        self.assertEqual(candidates[0]["latest_evidence_date"], "2026-10-05")
        self.assertEqual(body[0]["more_candidates"], 1)

    def test_associated_or_inactive_accounts_and_other_liabilities_are_never_proposed(self):
        self.add(
            RefundAccountMapping(liability_account_id=600, store_account_id=7),
            split(1, 100, 501), split(2, 100, 7),
            split(3, 101, 501), split(4, 101, 8),
            split(5, 102, 501), split(6, 102, 9),
            split(7, 103, 502), split(8, 103, 9),
            split(9, 104, 503), split(10, 104, 9),
            split(11, 105, 600), split(12, 105, 9),
            split(13, 106, 504), split(14, 106, 9),
        )

        body = self.proposals(
            [
                liability(501, "Refund Roma"),
                liability(502, "Refund Old", active=False),
                liability(503, "IOU Mario"),
                liability(600, "Refund Mapped"),
                liability(504, "  refund Milano"),
            ],
            [store(7, "Mapped store"), store(8, "Closed store", active=False), store(9, "Open store")],
        )

        by_liability = {p["liability_account_id"]: p for p in body}
        self.assertEqual(sorted(by_liability), [501, 504])
        self.assertEqual([c["store_account_id"] for c in by_liability[501]["candidates"]], [9])
        self.assertEqual([c["store_account_id"] for c in by_liability[504]["candidates"]], [9])

    def test_name_fallback_ranks_store_and_chain_matches_and_caps_candidates(self):
        self.add(
            split(1, 100, 8),
            split(2, 101, 8),
            split(3, 102, 7),
            # The chain-only match has the most purchases, so only its tier keeps it last.
            split(4, 103, 10),
            split(5, 104, 10),
            split(6, 105, 10),
        )
        with Session(self.engine) as session:
            chain = Company(name="Esselunga")
            session.add(chain)
            session.commit()
            chain_id = chain.id
        self.add(CompanyAccountLink(firefly_account_id=10, company_id=chain_id))

        body = self.proposals(
            [liability(501, "Refund - ESSELUNGA Roma")],
            [
                store(7, "Esselunga Roma"),
                store(8, "Roma Esselunga City"),
                store(9, "Esselunga City Roma"),
                store(10, "Market Roma"),
            ],
        )

        candidates = body[0]["candidates"]
        self.assertEqual([candidate["store_account_id"] for candidate in candidates], [7, 8, 9])
        self.assertEqual(
            candidates,
            [
                {
                    "store_account_id": account_id,
                    "basis": "name",
                    "evidence_count": 0,
                    "latest_evidence_date": None,
                }
                for account_id in (7, 8, 9)
            ],
        )
        self.assertEqual(body[0]["more_candidates"], 1)

    def test_name_fallback_breaks_equal_tier_and_purchase_count_by_name(self):
        self.add(
            split(1, 100, 7),
            split(2, 101, 8),
        )

        body = self.proposals(
            [liability(501, "Refund Esselunga Roma")],
            [store(7, "Roma Esselunga City"), store(8, "Esselunga City Roma")],
        )

        self.assertEqual(
            [candidate["store_account_id"] for candidate in body[0]["candidates"]],
            [8, 7],
        )

    def test_name_fallback_ranks_by_purchases_when_another_liability_has_evidence(self):
        self.add(
            split(1, 100, 501),
            split(2, 100, 7),
            split(3, 101, 8),
            split(4, 102, 8),
        )

        body = self.proposals(
            [liability(501, "Refund Coop"), liability(502, "Refund Esselunga Roma")],
            [store(7, "Coop"), store(8, "Roma Esselunga City"), store(9, "Esselunga City Roma")],
        )

        by_liability = {p["liability_account_id"]: p for p in body}
        self.assertEqual(by_liability[501]["candidates"][0]["basis"], "evidence")
        self.assertEqual(
            [candidate["store_account_id"] for candidate in by_liability[502]["candidates"]],
            [8, 9],
        )

    def test_name_fallback_does_not_suggest_without_words_or_a_match(self):
        body = self.proposals(
            [
                liability(501, "Refund"),
                liability(502, "RefundRoma"),
                liability(503, "Refund Atlantis"),
            ],
            [store(7, "Esselunga Roma")],
        )

        self.assertEqual(body, [])

    def test_evidence_wins_over_names_and_ineligible_evidence_blocks_fallback(self):
        self.add(
            RefundAccountMapping(liability_account_id=600, store_account_id=9),
            split(1, 100, 501),
            split(2, 100, 7),
            split(3, 200, 502),
            split(4, 200, 9),
        )

        body = self.proposals(
            [liability(501, "Refund Coop"), liability(502, "Refund Carrefour")],
            [
                store(7, "Esselunga Roma"),
                store(8, "Coop Milano"),
                store(9, "Old Carrefour"),
                store(10, "Carrefour"),
            ],
        )

        self.assertEqual(
            body,
            [
                {
                    "liability_account_id": 501,
                    "candidates": [
                        {
                            "store_account_id": 7,
                            "basis": "evidence",
                            "evidence_count": 1,
                            "latest_evidence_date": "2026-11-20",
                        }
                    ],
                    "more_candidates": 0,
                }
            ],
        )

    def test_unreachable_firefly_returns_502(self):
        with patch.object(
            firefly_client,
            "get_all_liability_accounts",
            new=AsyncMock(side_effect=httpx2.ConnectError("Firefly is down")),
        ), patch.object(firefly_client, "get_all_expense_accounts", new=AsyncMock(return_value=[])):
            response = self.client.get(PROPOSALS)

        self.assertEqual(response.status_code, 502)


if __name__ == "__main__":
    unittest.main()

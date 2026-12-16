import unittest
from unittest.mock import AsyncMock, patch
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine
from sqlalchemy.pool import StaticPool

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import AccountRole, AccountMetadata, RefundAccountMapping
from app.models.company import Company
from app.models.person import Person, PersonAccountLink, PersonAccountType


class AccountClassificationApiTests(unittest.TestCase):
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

    def test_categories_endpoint_empty_and_aggregated(self):
        # 1. Empty initially
        res = self.client.get("/api/v1/categories")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), [])

        # 2. Add company (should NOT leak into categories) and accounts with category
        with Session(self.engine) as session:
            comp1 = Company(name="Conad", default_category="Supermarket")
            comp2 = Company(name="Eni", default_category="Gas Station")
            session.add(comp1)
            session.add(comp2)
            meta1 = AccountMetadata(
                firefly_account_id=1,
                role=AccountRole.INDEPENDENT,
                category="Bakery",
            )
            # Duplicate category with different casing
            meta2 = AccountMetadata(
                firefly_account_id=2,
                role=AccountRole.INDEPENDENT,
                category="supermarket",
            )
            # Legacy leftover category on a chain account (must be ignored)
            meta3 = AccountMetadata(
                firefly_account_id=3,
                role=AccountRole.CHAIN,
                category="LegacyGhost",
            )
            session.add(meta1)
            session.add(meta2)
            session.add(meta3)
            session.commit()

        res = self.client.get("/api/v1/categories")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        # Categories now strictly reflect account_metadata categories, ignoring companies
        self.assertEqual(data, ["Bakery", "supermarket"])

        # 3. Unset or change accounts -> categories dynamically disappear
        self.client.put(
            "/api/v1/accounts/1/metadata",
            json={"role": "local_business", "category": None},
        )
        self.client.put(
            "/api/v1/accounts/2/metadata",
            json={"role": "person"},
        )
        res_empty = self.client.get("/api/v1/categories")
        self.assertEqual(res_empty.status_code, 200)
        self.assertEqual(res_empty.json(), [])

    def test_get_account_metadata_unclassified_fallback(self):
        res = self.client.get("/api/v1/accounts/999/metadata")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["firefly_account_id"], 999)
        self.assertEqual(data["role"], "unclassified")
        self.assertIsNone(data["category"])
        self.assertFalse(data["is_inherited_category"])
        self.assertIsNone(data["company_id"])

    def test_update_account_metadata_independent(self):
        payload = {
            "role": "independent",
            "category": "Pharmacy",
            "notes": "Main street pharmacy",
        }
        res = self.client.put("/api/v1/accounts/101/metadata", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["firefly_account_id"], 101)
        self.assertEqual(data["role"], "independent")
        self.assertEqual(data["category"], "Pharmacy")
        self.assertFalse(data["is_inherited_category"])
        self.assertIsNone(data["company_id"])
        self.assertEqual(data["notes"], "Main street pharmacy")

    def test_update_account_metadata_local_business_multi_types(self):
        payload = {
            "role": "local_business",
            "business_types": [" Bar/Cafe ", "bar/cafe", "Tobacconist", "   "],
            "category": "Food & Drink",
            "notes": "Bar and tobacconist shop",
        }
        res = self.client.put("/api/v1/accounts/101/metadata", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["firefly_account_id"], 101)
        self.assertEqual(data["role"], "local_business")
        self.assertEqual(data["business_types"], ["Bar/Cafe", "Tobacconist"])
        self.assertEqual(data["effective_business_types"], ["Bar/Cafe", "Tobacconist"])
        self.assertEqual(data["category"], "Food & Drink")
        self.assertFalse(data["is_inherited_category"])
        self.assertIsNone(data["company_id"])

    def test_chain_branch_inherits_and_extends_business_types(self):
        with Session(self.engine) as session:
            comp = Company(
                name="Eni",
                default_category="Gas Station",
                business_types=["Gas Station"],
            )
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id

        payload = {
            "role": "chain",
            "company_id": comp_id,
            "business_types": ["Bar/Cafe", "Carwash"],
        }
        res = self.client.put("/api/v1/accounts/102/metadata", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["role"], "chain")
        self.assertEqual(data["company_id"], comp_id)
        self.assertIsNone(data["category"])
        self.assertFalse(data["is_inherited_category"])
        self.assertEqual(data["inherited_business_types"], ["Gas Station"])
        self.assertEqual(data["business_types"], ["Bar/Cafe", "Carwash"])
        self.assertEqual(
            data["effective_business_types"],
            ["Gas Station", "Bar/Cafe", "Carwash"],
        )

    def test_update_chain_account_metadata_strips_duplicate_inherited_types(self):
        """
        Regression test: Verify that if a payload attempts to add a business type
        that is already inherited from the parent chain (e.g. 'Fast Food' on Burger King),
        the backend automatically purges the duplicate from the branch's business_types.
        """
        with Session(self.engine) as session:
            comp = Company(
                name="Burger King",
                default_category="Fast Food",
                business_types=["Fast Food"],
            )
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id

        payload = {
            "role": "chain",
            "company_id": comp_id,
            "business_types": ["Fast Food", "Drive-thru", "fast food"],
        }
        res = self.client.put("/api/v1/accounts/103/metadata", json=payload)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["role"], "chain")
        self.assertEqual(data["inherited_business_types"], ["Fast Food"])
        # 'Fast Food' must not be in local business_types because it's already inherited
        self.assertEqual(data["business_types"], ["Drive-thru"])
        # effective_business_types contains each type exactly once
        self.assertEqual(data["effective_business_types"], ["Fast Food", "Drive-thru"])

    def test_update_account_metadata_chain_requires_valid_company(self):
        # Missing company_id
        res = self.client.put(
            "/api/v1/accounts/102/metadata",
            json={"role": "chain"},
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("company_id is required", res.json()["detail"])

        # Non-existent company_id
        res = self.client.put(
            "/api/v1/accounts/102/metadata",
            json={"role": "chain", "company_id": 9999},
        )
        self.assertEqual(res.status_code, 404)

        # Create company and link
        with Session(self.engine) as session:
            comp = Company(name="Lidl", default_category="Supermarket")
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id

        res = self.client.put(
            "/api/v1/accounts/102/metadata",
            json={"role": "chain", "company_id": comp_id},
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["role"], "chain")
        self.assertEqual(data["company_id"], comp_id)
        self.assertEqual(data["company_name"], "Lidl")
        self.assertIsNone(data["category"])
        self.assertFalse(data["is_inherited_category"])

    def test_update_account_metadata_person_clears_associations(self):
        # First set as independent
        self.client.put(
            "/api/v1/accounts/103/metadata",
            json={"role": "independent", "category": "Bar"},
        )
        # Then switch to person
        res = self.client.put(
            "/api/v1/accounts/103/metadata",
            json={"role": "person"},
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["role"], "person")
        self.assertIsNone(data["category"])
        self.assertIsNone(data["company_id"])

    def test_refund_account_mapping_is_one_to_one_and_can_be_removed(self):
        async def get_account(account_id, expected_type=None):
            account_type = "liabilities" if account_id >= 500 else "expense"
            if expected_type != account_type:
                return None
            return {
                "id": str(account_id),
                "attributes": {"type": account_type, "name": f"Account {account_id}"},
            }

        with patch(
            "app.api.v1.accounts.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=get_account),
        ), patch(
            "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
            new=AsyncMock(return_value=[]),
        ) as get_history:
            first = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 501, "store_account_id": 77},
            )
            second = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 502, "store_account_id": 88},
            )
            duplicate_store = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 503, "store_account_id": 77},
            )
            changed_to_occupied = self.client.put(
                "/api/v1/accounts/refund-mappings/501",
                json={"store_account_id": 88},
            )
            changed = self.client.put(
                "/api/v1/accounts/refund-mappings/501",
                json={"store_account_id": 99},
            )
            self.assertEqual(get_history.await_count, 2)

        self.assertEqual(first.status_code, 201)
        self.assertEqual(first.json()["history_status"], "completed")
        self.assertEqual(second.status_code, 201)
        self.assertEqual(duplicate_store.status_code, 409)
        self.assertEqual(changed_to_occupied.status_code, 409)
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.json()["store_account_id"], 99)

        with Session(self.engine) as session:
            mapping = session.get(RefundAccountMapping, 501)
            self.assertIsNotNone(mapping)
            self.assertEqual(mapping.store_account_id, 99)
            self.assertEqual(session.get(RefundAccountMapping, 502).store_account_id, 88)

        removed = self.client.delete("/api/v1/accounts/refund-mappings/501")
        self.assertEqual(removed.status_code, 204)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(RefundAccountMapping, 501))

        with patch("app.api.v1.accounts.firefly_client.get_account_by_id", new=AsyncMock(side_effect=get_account)), patch(
            "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
            new=AsyncMock(return_value=[]),
        ):
            freed_store = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 503, "store_account_id": 99},
            )
        self.assertEqual(freed_store.status_code, 201, freed_store.text)

    def test_refund_mapping_remains_confirmed_and_retryable_after_history_failure(self):
        async def get_account(account_id, expected_type=None):
            return {
                "id": str(account_id),
                "attributes": {"type": expected_type, "name": f"Account {account_id}"},
            }

        with patch(
            "app.api.v1.accounts.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=get_account),
        ), patch(
            "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
            new=AsyncMock(
                side_effect=[
                    RuntimeError("Firefly transaction group 55 was not found"),
                    [],
                ]
            ),
        ) as get_history:
            created = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 501, "store_account_id": 77},
            )
            after_failure = self.client.get("/api/v1/accounts/refund-mappings")
            retried = self.client.post(
                "/api/v1/accounts/refund-mappings/501/history"
            )

        self.assertEqual(created.status_code, 502)
        self.assertIn("Refund account was associated", created.json()["detail"])
        self.assertEqual(after_failure.json()[0]["history_status"], "failed")
        self.assertIn("transaction group 55", after_failure.json()[0]["history_error"])
        self.assertEqual(retried.status_code, 200)
        self.assertEqual(retried.json()["history_status"], "completed")
        self.assertEqual(get_history.await_count, 2)

    def test_refund_mapping_rejects_ids_that_are_not_a_liability_and_store(self):
        async def get_account(account_id, expected_type=None):
            actual_type = "asset" if account_id == 700 else "expense"
            if expected_type != actual_type:
                return None
            return {"id": str(account_id), "attributes": {"type": actual_type}}

        with patch(
            "app.api.v1.accounts.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=get_account),
        ), patch(
            "app.services.refund_accounts.firefly_client.get_all_complete_transactions_for_account",
            new=AsyncMock(return_value=[]),
        ) as get_history:
            response = self.client.post(
                "/api/v1/accounts/refund-mappings",
                json={"liability_account_id": 700, "store_account_id": 77},
            )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(get_history.await_count, 0)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(RefundAccountMapping, 700))

    @patch("app.api.v1.firefly.firefly_client.get_all_liability_accounts")
    def test_liability_directory_keeps_identity_and_activity(self, get_accounts):
        get_accounts.return_value = [
            {"id": "501", "attributes": {"name": "Returns", "active": True}},
            {"id": "502", "attributes": {"name": "Returns", "active": False}},
        ]
        response = self.client.get("/api/v1/firefly/liability-accounts")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [
            {
                "id": 501,
                "name": "Returns",
                "active": True,
                "currency_code": None,
                "liability_type": None,
                "current_balance": None,
                "person_id": None,
                "person_name": None,
            },
            {
                "id": 502,
                "name": "Returns",
                "active": False,
                "currency_code": None,
                "liability_type": None,
                "current_balance": None,
                "person_id": None,
                "person_name": None,
            },
        ])

    @patch("app.api.v1.firefly.firefly_client.get_all_liability_accounts")
    def test_failed_liability_directory_is_not_an_empty_list(self, get_accounts):
        get_accounts.side_effect = RuntimeError("Firefly unavailable")
        response = self.client.get("/api/v1/firefly/liability-accounts")
        self.assertEqual(response.status_code, 502)
        self.assertIn("Firefly unavailable", response.json()["detail"])

    @patch("app.api.v1.firefly.firefly_client.get_all_liability_accounts")
    def test_liability_directory_rejects_an_incomplete_account(self, get_accounts):
        get_accounts.return_value = [{"id": "501", "attributes": {"active": True}}]
        self.assertEqual(self.client.get("/api/v1/firefly/liability-accounts").status_code, 502)

    @patch("app.api.v1.firefly.firefly_client.get_all_expense_accounts")
    def test_list_expense_accounts_enrichment(self, mock_get_all):
        mock_get_all.return_value = [
            {"id": "1", "attributes": {"name": "Conad Via Roma", "active": True}},
            {"id": "2", "attributes": {"name": "Panificio Rossi", "active": True}},
            {"id": "3", "attributes": {"name": "Alice", "active": True}},
            {"id": "4", "attributes": {"name": "Enel", "active": True}},
        ]

        with Session(self.engine) as session:
            comp = Company(name="Conad", default_category="Supermarket")
            session.add(comp)
            session.commit()
            session.refresh(comp)

            # Account 1: Chain
            meta1 = AccountMetadata(
                firefly_account_id=1,
                role=AccountRole.CHAIN,
                company_id=comp.id,
            )
            # Account 2: Independent
            meta2 = AccountMetadata(
                firefly_account_id=2,
                role=AccountRole.INDEPENDENT,
                category="Bakery",
            )
            # Account 3: Person
            meta3 = AccountMetadata(
                firefly_account_id=3,
                role=AccountRole.PERSON,
            )
            # Account 4: Unclassified (no row in DB)
            session.add_all([meta1, meta2, meta3])
            session.commit()

        res = self.client.get("/api/v1/firefly/expense-accounts")
        self.assertEqual(res.status_code, 200)
        items = res.json()
        self.assertEqual(len(items), 4)

        acc1 = next(a for a in items if a["id"] == 1)
        self.assertEqual(acc1["role"], "chain")
        self.assertIsNone(acc1["category"])
        self.assertFalse(acc1["is_inherited_category"])
        self.assertEqual(acc1["company_name"], "Conad")
        self.assertEqual(acc1["effective_business_types"], ["Supermarket"])

        acc2 = next(a for a in items if a["id"] == 2)
        self.assertEqual(acc2["role"], "independent")
        self.assertEqual(acc2["category"], "Bakery")
        self.assertFalse(acc2["is_inherited_category"])

        acc3 = next(a for a in items if a["id"] == 3)
        self.assertEqual(acc3["role"], "person")
        self.assertIsNone(acc3["category"])

        acc4 = next(a for a in items if a["id"] == 4)
        self.assertEqual(acc4["role"], "unclassified")
        self.assertIsNone(acc4["category"])
        self.assertIsNone(acc4["company_id"])

    def test_delete_company_unlinks_account_metadata(self):
        with Session(self.engine) as session:
            comp = Company(name="Esselunga", default_category="Supermarket")
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id

            meta = AccountMetadata(
                firefly_account_id=505,
                role=AccountRole.CHAIN,
                company_id=comp_id,
            )
            session.add(meta)
            session.commit()

        # Delete company
        res = self.client.delete(f"/api/v1/companies/{comp_id}")
        self.assertEqual(res.status_code, 204)

        # Check account metadata is reset to unclassified
        meta_res = self.client.get("/api/v1/accounts/505/metadata")
        self.assertEqual(meta_res.status_code, 200)
        self.assertEqual(meta_res.json()["role"], "unclassified")
        self.assertIsNone(meta_res.json()["company_id"])

    def test_person_classification_sync_with_person_account_link(self):
        with Session(self.engine) as session:
            p1 = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            p2 = Person(display_name="Enrico Casella", normalized_name="enrico casella")
            session.add_all([p1, p2])
            session.commit()
            session.refresh(p1)
            session.refresh(p2)
            p1_id, p2_id = p1.id, p2.id

        firefly_accounts = {
            101: {"id": "101", "attributes": {"type": "expense", "name": "Martina Puccio", "currency_code": "EUR"}},
            102: {"id": "102", "attributes": {"type": "expense", "name": "Martina Alt", "currency_code": "EUR"}},
        }

        async def get_acc(acc_id: int, expected_type=None):
            acc = firefly_accounts.get(acc_id)
            if acc and (not expected_type or acc["attributes"]["type"] == expected_type):
                return acc
            return None

        with patch("app.services.people.firefly_client.get_account_by_id", new=AsyncMock(side_effect=get_acc)):
            # 1. Link expense 101 to Martina Puccio via metadata PUT
            res = self.client.put(
                "/api/v1/accounts/101/metadata",
                json={"role": "person", "person_id": p1_id},
            )
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertEqual(body["role"], "person")
            self.assertEqual(body["person_id"], p1_id)
            self.assertEqual(body["person_name"], "Martina Puccio")

            get_res = self.client.get("/api/v1/accounts/101/metadata")
            self.assertEqual(get_res.status_code, 200)
            self.assertEqual(get_res.json()["person_id"], p1_id)
            self.assertEqual(get_res.json()["person_name"], "Martina Puccio")

            # 2. Second EUR expense account on same person -> 409 Conflict
            conflict = self.client.put(
                "/api/v1/accounts/102/metadata",
                json={"role": "person", "person_id": p1_id},
            )
            self.assertEqual(conflict.status_code, 409)

            # 3. Reassign expense 101 to Enrico Casella cleanly
            reassigned = self.client.put(
                "/api/v1/accounts/101/metadata",
                json={"role": "person", "person_id": p2_id},
            )
            self.assertEqual(reassigned.status_code, 200)
            self.assertEqual(reassigned.json()["person_id"], p2_id)
            self.assertEqual(reassigned.json()["person_name"], "Enrico Casella")

            # 4. Unknown person_id -> 404
            missing = self.client.put(
                "/api/v1/accounts/101/metadata",
                json={"role": "person", "person_id": 99999},
            )
            self.assertEqual(missing.status_code, 404)

    def test_person_classification_unlink_and_preserve_semantics(self):
        with Session(self.engine) as session:
            p1 = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            session.add(p1)
            session.commit()
            session.refresh(p1)
            p1_id = p1.id
            session.add(
                AccountMetadata(
                    firefly_account_id=101,
                    role=AccountRole.PERSON,
                )
            )
            session.add(
                PersonAccountLink(
                    firefly_account_id=101,
                    person_id=p1_id,
                    account_type=PersonAccountType.EXPENSE,
                    currency_code="EUR",
                )
            )
            session.commit()

        # 1. Omitting person_id preserves existing PersonAccountLink
        preserved = self.client.put(
            "/api/v1/accounts/101/metadata",
            json={"role": "person"},
        )
        self.assertEqual(preserved.status_code, 200)
        self.assertEqual(preserved.json()["person_id"], p1_id)
        self.assertEqual(preserved.json()["person_name"], "Martina Puccio")

        # 2. Explicit person_id=None unlinks while keeping role="person"
        unlinked = self.client.put(
            "/api/v1/accounts/101/metadata",
            json={"role": "person", "person_id": None},
        )
        self.assertEqual(unlinked.status_code, 200)
        self.assertEqual(unlinked.json()["role"], "person")
        self.assertIsNone(unlinked.json()["person_id"])
        self.assertIsNone(unlinked.json()["person_name"])
        with Session(self.engine) as session:
            self.assertIsNone(session.get(PersonAccountLink, 101))

        # Re-link, then switch role away from person -> deletes link
        with Session(self.engine) as session:
            session.add(
                PersonAccountLink(
                    firefly_account_id=101,
                    person_id=p1_id,
                    account_type=PersonAccountType.EXPENSE,
                    currency_code="EUR",
                )
            )
            session.commit()

        switched = self.client.put(
            "/api/v1/accounts/101/metadata",
            json={"role": "service", "category": "Subscriptions"},
        )
        self.assertEqual(switched.status_code, 200)
        self.assertEqual(switched.json()["role"], "service")
        self.assertIsNone(switched.json()["person_id"])
        with Session(self.engine) as session:
            self.assertIsNone(session.get(PersonAccountLink, 101))

    @patch("app.api.v1.firefly.firefly_client.get_all_revenue_accounts", new_callable=AsyncMock)
    @patch("app.api.v1.firefly.firefly_client.get_all_liability_accounts", new_callable=AsyncMock)
    @patch("app.api.v1.firefly.firefly_client.get_all_expense_accounts", new_callable=AsyncMock)
    def test_firefly_directories_include_currency_and_person_enrichment(
        self, mock_exp, mock_liab, mock_rev
    ):
        mock_exp.return_value = [
            {"id": "101", "attributes": {"name": "Martina Puccio", "active": True, "currency_code": "EUR"}},
        ]
        mock_liab.return_value = [
            {
                "id": "6291663",
                "attributes": {
                    "name": "IOU Enrico Casella USD",
                    "active": True,
                    "currency_code": "USD",
                    "liability_type": "debt",
                    "current_balance": "12.50",
                },
            }
        ]
        mock_rev.return_value = [
            {"id": "6291692", "attributes": {"name": "Margins Martina Puccio", "active": True, "currency_code": "EUR"}},
            {"id": "6291999", "attributes": {"name": "Margins Old", "active": False, "currency_code": "EUR"}},
        ]

        with Session(self.engine) as session:
            martina = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            enrico = Person(display_name="Enrico Casella", normalized_name="enrico casella")
            session.add_all([martina, enrico])
            session.commit()
            session.refresh(martina)
            session.refresh(enrico)
            session.add_all([
                AccountMetadata(firefly_account_id=101, role=AccountRole.PERSON),
                PersonAccountLink(
                    firefly_account_id=101,
                    person_id=martina.id,
                    account_type=PersonAccountType.EXPENSE,
                    currency_code="EUR",
                ),
                PersonAccountLink(
                    firefly_account_id=6291663,
                    person_id=enrico.id,
                    account_type=PersonAccountType.LIABILITY,
                    currency_code="USD",
                ),
                PersonAccountLink(
                    firefly_account_id=6291692,
                    person_id=martina.id,
                    account_type=PersonAccountType.REVENUE,
                    currency_code="EUR",
                ),
            ])
            session.commit()
            martina_id, enrico_id = martina.id, enrico.id

        exp_res = self.client.get("/api/v1/firefly/expense-accounts")
        self.assertEqual(exp_res.status_code, 200)
        self.assertEqual(exp_res.json()[0]["currency_code"], "EUR")
        self.assertEqual(exp_res.json()[0]["person_id"], martina_id)
        self.assertEqual(exp_res.json()[0]["person_name"], "Martina Puccio")

        liab_res = self.client.get("/api/v1/firefly/liability-accounts")
        self.assertEqual(liab_res.status_code, 200)
        liab = liab_res.json()[0]
        self.assertEqual(liab["currency_code"], "USD")
        self.assertEqual(liab["liability_type"], "debt")
        self.assertEqual(liab["current_balance"], "12.50")
        self.assertEqual(liab["person_id"], enrico_id)
        self.assertEqual(liab["person_name"], "Enrico Casella")

        rev_default = self.client.get("/api/v1/firefly/revenue-accounts")
        self.assertEqual(rev_default.status_code, 200)
        self.assertEqual(len(rev_default.json()), 1)
        rev = rev_default.json()[0]
        self.assertTrue(rev["active"])
        self.assertEqual(rev["currency_code"], "EUR")
        self.assertEqual(rev["person_id"], martina_id)
        self.assertEqual(rev["person_name"], "Martina Puccio")

        rev_all = self.client.get("/api/v1/firefly/revenue-accounts?include_inactive=true")
        self.assertEqual(rev_all.status_code, 200)
        self.assertEqual(len(rev_all.json()), 2)
        self.assertFalse(next(r for r in rev_all.json() if r["id"] == 6291999)["active"])

    @patch("app.api.v1.firefly.firefly_client.get_expense_account")
    def test_get_single_expense_account_includes_currency_and_person(self, mock_get_one):
        mock_get_one.return_value = {
            "id": "101",
            "attributes": {"name": "Martina Puccio", "active": True, "currency_code": "EUR"},
        }
        with Session(self.engine) as session:
            martina = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            session.add(martina)
            session.commit()
            session.refresh(martina)
            session.add(AccountMetadata(firefly_account_id=101, role=AccountRole.PERSON))
            session.add(
                PersonAccountLink(
                    firefly_account_id=101,
                    person_id=martina.id,
                    account_type=PersonAccountType.EXPENSE,
                    currency_code="EUR",
                )
            )
            session.commit()
            martina_id = martina.id

        res = self.client.get("/api/v1/firefly/expense-accounts/101")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["currency_code"], "EUR")
        self.assertEqual(data["person_id"], martina_id)
        self.assertEqual(data["person_name"], "Martina Puccio")

    @patch("app.api.v1.firefly.firefly_client.get_all_revenue_accounts")
    @patch("app.api.v1.firefly.load_person_link_map")
    def test_list_revenue_accounts_does_not_mask_local_db_errors_as_502(
        self, mock_load_links, mock_rev
    ):
        mock_rev.return_value = [
            {"id": "6291692", "attributes": {"name": "Margins Martina", "active": True}},
        ]
        mock_load_links.side_effect = RuntimeError("local sqlite failure")
        local_client = TestClient(app, raise_server_exceptions=False)
        res = local_client.get("/api/v1/firefly/revenue-accounts")
        self.assertEqual(res.status_code, 500)

    @patch("app.api.v1.firefly.firefly_client.get_all_bills")
    def test_list_firefly_bills_filters_active_sorts_and_handles_502(self, mock_bills):
        mock_bills.return_value = [
            {
                "id": "11",
                "attributes": {
                    "name": "Spotify Family",
                    "active": True,
                    "amount_min": "20.99",
                    "amount_max": "20.99",
                    "currency_code": "EUR",
                    "repeat_freq": "monthly",
                },
            },
            {
                "id": "12",
                "attributes": {"name": "Archived Plan", "active": False},
            },
            {
                "id": "10",
                "attributes": {
                    "name": "Apple iCloud+ 2TB",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            {
                "id": "13",
                "attributes": None,
            },
        ]

        res_default = self.client.get("/api/v1/firefly/bills")
        self.assertEqual(res_default.status_code, 200)
        self.assertEqual([b["id"] for b in res_default.json()], [10, 13, 11])
        self.assertEqual(res_default.json()[2]["repeat_freq"], "monthly")

        res_all = self.client.get("/api/v1/firefly/bills?include_inactive=true")
        self.assertEqual(res_all.status_code, 200)
        self.assertEqual([b["id"] for b in res_all.json()], [10, 12, 13, 11])

        mock_bills.side_effect = RuntimeError("Firefly offline")
        self.assertEqual(self.client.get("/api/v1/firefly/bills").status_code, 502)

    @patch("app.api.v1.firefly.firefly_client.get_all_categories")
    def test_list_firefly_categories_sorts_handles_null_attributes_and_502(self, mock_cats):
        mock_cats.return_value = [
            {"id": "2", "attributes": {"name": "Subscriptions"}},
            {"id": "3", "attributes": None},
            {"id": "1", "attributes": {"name": "Purchase for others"}},
        ]

        res = self.client.get("/api/v1/firefly/categories")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.json(),
            [
                {"id": 1, "name": "Purchase for others"},
                {"id": 2, "name": "Subscriptions"},
            ],
        )

        mock_cats.side_effect = RuntimeError("Firefly offline")
        self.assertEqual(self.client.get("/api/v1/firefly/categories").status_code, 502)

    @patch("app.api.v1.firefly.firefly_client.get_all_tags")
    def test_list_firefly_tags_sorts_handles_null_attributes_and_502(self, mock_tags):
        mock_tags.return_value = [
            {"id": "2", "attributes": {"tag": "Subscription"}},
            {"id": "3", "attributes": None},
            {"id": "4", "attributes": {"tag": "   "}},
            {"id": "5", "attributes": {"tag": "subscription"}},
            {"id": "1", "attributes": {"tag": "Splitwise"}},
        ]

        res = self.client.get("/api/v1/firefly/tags")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            res.json(),
            [
                {"id": 1, "name": "Splitwise"},
                {"id": 2, "name": "Subscription"},
            ],
        )

        mock_tags.side_effect = RuntimeError("Firefly offline")
        self.assertEqual(self.client.get("/api/v1/firefly/tags").status_code, 502)


if __name__ == "__main__":
    unittest.main()

import unittest
from unittest.mock import AsyncMock, patch

import httpx2
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.account_metadata import AccountMetadata, AccountRole, RefundAccountMapping
from app.models.company import Company, CompanyAccountLink
from app.models.person import (
    Person,
    PersonAccountLink,
    PersonAccountType,
    PersonAccountTypeDecorator,
)
from app.models.shared_subscription import SharedSubscription, SharedSubscriptionMember
from app.services.people import (
    extract_person_candidate_name,
    firefly_client as people_firefly_client,
    get_person_account_for_currency,
    list_people_with_account_type,
)


class PeopleApiAndServiceTests(unittest.TestCase):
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

        self.firefly_accounts = {
            101: {
                "id": "101",
                "attributes": {
                    "type": "expense",
                    "name": "Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            102: {
                "id": "102",
                "attributes": {
                    "type": "expense",
                    "name": "Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            6291662: {
                "id": "6291662",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                    "current_balance": "0.00",
                    "liability_type": "debt",
                },
            },
            6291663: {
                "id": "6291663",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Enrico Casella USD",
                    "active": True,
                    "currency_code": "USD",
                    "current_balance": "12.50",
                    "liability_type": "debt",
                },
            },
            6291689: {
                "id": "6291689",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                    "current_balance": "-2.58",
                    "liability_type": "debt",
                },
            },
            6291777: {
                "id": "6291777",
                "attributes": {
                    "type": "revenue",
                    "name": "Margins Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            6291778: {
                "id": "6291778",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU No Currency Legacy",
                    "active": True,
                    "currency_code": None,
                    "current_balance": "0.00",
                    "liability_type": "debt",
                },
            },
            6291688: {
                "id": "6291688",
                "attributes": {
                    "type": "liabilities",
                    "name": "Refunds Amazon",
                    "active": True,
                    "currency_code": "EUR",
                    "current_balance": "276.83",
                    "liability_type": "debt",
                },
            },
        }

    def tearDown(self):
        app.dependency_overrides.clear()
        SQLModel.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _mock_firefly(self, *, default_currency: str = "EUR"):
        accounts = self.firefly_accounts

        async def get_account_by_id(account_id: int, expected_type=None):
            acc = accounts.get(account_id)
            if not acc:
                return None
            if expected_type and acc["attributes"]["type"] != expected_type:
                return None
            return acc

        def get_all_by_type(acc_type: str):
            return [a for a in accounts.values() if a["attributes"]["type"] == acc_type]

        return patch.multiple(
            "app.services.people.firefly_client",
            get_account_by_id=AsyncMock(side_effect=get_account_by_id),
            get_default_currency_code=AsyncMock(return_value=default_currency),
            get_all_expense_accounts=AsyncMock(side_effect=lambda: get_all_by_type("expense")),
            get_all_liability_accounts=AsyncMock(
                side_effect=lambda: get_all_by_type("liabilities")
            ),
            get_all_revenue_accounts=AsyncMock(side_effect=lambda: get_all_by_type("revenue")),
        )

    def test_people_crud_lifecycle_and_name_uniqueness(self):
        with self._mock_firefly():
            res = self.client.post(
                "/api/v1/people",
                json={"display_name": "  Martina   Puccio ", "notes": "  iCloud+  "},
            )
            self.assertEqual(res.status_code, 201)
            martina = res.json()
            self.assertEqual(martina["display_name"], "Martina Puccio")
            self.assertEqual(martina["notes"], "iCloud+")
            self.assertEqual(martina["accounts"], [])

            # Duplicate normalized_name -> 409
            dup = self.client.post(
                "/api/v1/people",
                json={"display_name": "martina puccio"},
            )
            self.assertEqual(dup.status_code, 409)

            # Blank display_name -> 400
            blank = self.client.post("/api/v1/people", json={"display_name": "   "})
            self.assertEqual(blank.status_code, 400)

            # Create another person for sorting check
            enrico_res = self.client.post(
                "/api/v1/people",
                json={"display_name": "enrico casella"},
            )
            self.assertEqual(enrico_res.status_code, 201)
            enrico = enrico_res.json()

            # List sorted case-insensitively
            listed = self.client.get("/api/v1/people")
            self.assertEqual(listed.status_code, 200)
            self.assertEqual(
                [p["display_name"] for p in listed.json()],
                ["enrico casella", "Martina Puccio"],
            )

            # Get single & 404
            single = self.client.get(f"/api/v1/people/{martina['id']}")
            self.assertEqual(single.status_code, 200)
            self.assertEqual(single.json()["display_name"], "Martina Puccio")
            self.assertEqual(self.client.get("/api/v1/people/99999").status_code, 404)

            # Patch display_name & explicitly clear notes
            patched = self.client.patch(
                f"/api/v1/people/{enrico['id']}",
                json={"display_name": "Enrico Casella", "notes": None},
            )
            self.assertEqual(patched.status_code, 200)
            self.assertEqual(patched.json()["display_name"], "Enrico Casella")
            self.assertIsNone(patched.json()["notes"])

            # Patch conflict -> 409, blank -> 400
            self.assertEqual(
                self.client.patch(
                    f"/api/v1/people/{enrico['id']}",
                    json={"display_name": "MARTINA PUCCIO"},
                ).status_code,
                409,
            )
            self.assertEqual(
                self.client.patch(
                    f"/api/v1/people/{enrico['id']}",
                    json={"display_name": "  "},
                ).status_code,
                400,
            )

    def test_multi_currency_linking_invariants_and_fallback_currency(self):
        with Session(self.engine) as session:
            session.add(RefundAccountMapping(liability_account_id=6291688, store_account_id=50))
            session.commit()

        with self._mock_firefly(default_currency="CHF"):
            enrico = self.client.post(
                "/api/v1/people", json={"display_name": "Enrico Casella"}
            ).json()
            martina = self.client.post(
                "/api/v1/people", json={"display_name": "Martina Puccio"}
            ).json()

            # Link EUR liability, USD liability, EUR revenue, EUR expense
            for acc_id, acc_type in [
                (6291662, "liability"),
                (6291663, "liability"),
                (6291777, "revenue"),
                (102, "expense"),
            ]:
                r = self.client.post(
                    f"/api/v1/people/{enrico['id']}/accounts",
                    json={"firefly_account_id": acc_id, "account_type": acc_type},
                )
                self.assertEqual(r.status_code, 201, r.text)

            fetched = self.client.get(f"/api/v1/people/{enrico['id']}").json()
            self.assertTrue(fetched["firefly_enriched"])
            self.assertEqual(len(fetched["accounts"]), 4)
            by_id = {a["firefly_account_id"]: a for a in fetched["accounts"]}
            self.assertEqual(by_id[6291662]["currency_code"], "EUR")
            self.assertEqual(by_id[6291663]["currency_code"], "USD")
            self.assertEqual(by_id[6291663]["current_balance"], "12.50")
            self.assertEqual(by_id[6291663]["account_name"], "IOU Enrico Casella USD")

            # Fallback currency when Firefly returns currency_code: None -> CHF
            r_fallback = self.client.post(
                f"/api/v1/people/{martina['id']}/accounts",
                json={"firefly_account_id": 6291778, "account_type": "liability"},
            )
            self.assertEqual(r_fallback.status_code, 201)
            self.assertEqual(r_fallback.json()["accounts"][0]["currency_code"], "CHF")

            # Duplicate (person_id, liability, EUR) -> 409
            dup_slot = self.client.post(
                f"/api/v1/people/{enrico['id']}/accounts",
                json={"firefly_account_id": 6291689, "account_type": "liability"},
            )
            self.assertEqual(dup_slot.status_code, 409)

            # Same firefly_account_id on another person -> 409
            dup_owner = self.client.post(
                f"/api/v1/people/{martina['id']}/accounts",
                json={"firefly_account_id": 6291662, "account_type": "liability"},
            )
            self.assertEqual(dup_owner.status_code, 409)

            # Liability in RefundAccountMapping -> 409
            refund_conflict = self.client.post(
                f"/api/v1/people/{martina['id']}/accounts",
                json={"firefly_account_id": 6291688, "account_type": "liability"},
            )
            self.assertEqual(refund_conflict.status_code, 409)

            # Missing account or wrong Firefly type -> 404
            self.assertEqual(
                self.client.post(
                    f"/api/v1/people/{martina['id']}/accounts",
                    json={"firefly_account_id": 999999, "account_type": "liability"},
                ).status_code,
                404,
            )
            self.assertEqual(
                self.client.post(
                    f"/api/v1/people/{martina['id']}/accounts",
                    json={"firefly_account_id": 101, "account_type": "liability"},
                ).status_code,
                404,
            )

        # Firefly transport error -> 502
        with patch(
            "app.services.people.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=httpx2.ConnectError("offline")),
        ):
            r_err = self.client.post(
                f"/api/v1/people/{martina['id']}/accounts",
                json={"firefly_account_id": 6291689, "account_type": "liability"},
            )
            self.assertEqual(r_err.status_code, 502)

    def test_atomic_create_with_accounts_and_bulk_attach(self):
        with self._mock_firefly():
            # Creating person with an invalid account rolls back person creation too
            bad_create = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Ghost Person",
                    "accounts": [
                        {"firefly_account_id": 101, "account_type": "expense"},
                        {"firefly_account_id": 999999, "account_type": "liability"},
                    ],
                },
            )
            self.assertEqual(bad_create.status_code, 404)
            with Session(self.engine) as session:
                self.assertEqual(session.exec(select(Person)).all(), [])
                self.assertEqual(session.exec(select(PersonAccountLink)).all(), [])

            # Valid atomic creation with multi-currency accounts
            good_create = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                        {"firefly_account_id": 6291663, "account_type": "liability"},
                    ],
                },
            )
            self.assertEqual(good_create.status_code, 201)
            enrico_id = good_create.json()["id"]
            self.assertEqual(len(good_create.json()["accounts"]), 2)

            # Empty bulk list -> 400
            self.assertEqual(
                self.client.post(
                    f"/api/v1/people/{enrico_id}/accounts/bulk",
                    json={"accounts": []},
                ).status_code,
                400,
            )

            # Conflicting batch in bulk (slot collision with already-linked EUR liability) -> 409, zero partial writes
            bad_bulk = self.client.post(
                f"/api/v1/people/{enrico_id}/accounts/bulk",
                json={
                    "accounts": [
                        {"firefly_account_id": 6291777, "account_type": "revenue"},
                        {"firefly_account_id": 6291689, "account_type": "liability"},
                    ]
                },
            )
            self.assertEqual(bad_bulk.status_code, 409)
            self.assertEqual(len(self.client.get(f"/api/v1/people/{enrico_id}").json()["accounts"]), 2)

            # Valid bulk attach
            good_bulk = self.client.post(
                f"/api/v1/people/{enrico_id}/accounts/bulk",
                json={
                    "accounts": [
                        {"firefly_account_id": 6291777, "account_type": "revenue"},
                        {"firefly_account_id": 102, "account_type": "expense"},
                    ]
                },
            )
            self.assertEqual(good_bulk.status_code, 201)
            self.assertEqual(len(good_bulk.json()["accounts"]), 4)

    def test_bidirectional_account_metadata_sync_on_link_unlink_and_delete(self):
        with Session(self.engine) as session:
            comp = Company(name="SomeChain")
            session.add(comp)
            session.commit()
            session.refresh(comp)
            session.add(
                AccountMetadata(
                    firefly_account_id=101,
                    role=AccountRole.CHAIN,
                    company_id=comp.id,
                    category="Groceries",
                    business_types=["Supermarket"],
                )
            )
            session.add(
                AccountMetadata(
                    firefly_account_id=102,
                    role=AccountRole.SERVICE,
                    category="Subscriptions",
                )
            )
            session.commit()

        with self._mock_firefly():
            martina = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Martina Puccio",
                    "accounts": [
                        {"firefly_account_id": 101, "account_type": "expense"},
                        {"firefly_account_id": 6291689, "account_type": "liability"},
                    ],
                },
            ).json()

            with Session(self.engine) as session:
                meta_101 = session.get(AccountMetadata, 101)
                self.assertIsNotNone(meta_101)
                self.assertEqual(meta_101.role, AccountRole.PERSON)
                self.assertIsNone(meta_101.company_id)
                self.assertIsNone(meta_101.category)
                self.assertEqual(meta_101.business_types, [])
                self.assertIsNone(meta_101.music_store_provider)

            # Unlinking expense account resets AccountMetadata.role to UNCLASSIFIED
            del_link = self.client.delete(f"/api/v1/people/{martina['id']}/accounts/101")
            self.assertEqual(del_link.status_code, 204)
            with Session(self.engine) as session:
                self.assertEqual(session.get(AccountMetadata, 101).role, AccountRole.UNCLASSIFIED)
                self.assertIsNone(session.get(PersonAccountLink, 101))

            # Link expense 102 then delete Person -> resets 102 to UNCLASSIFIED & cascades links
            enrico = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [
                        {"firefly_account_id": 102, "account_type": "expense"},
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                    ],
                },
            ).json()
            with Session(self.engine) as session:
                self.assertEqual(session.get(AccountMetadata, 102).role, AccountRole.PERSON)

            del_person = self.client.delete(f"/api/v1/people/{enrico['id']}")
            self.assertEqual(del_person.status_code, 204)
            with Session(self.engine) as session:
                self.assertIsNone(session.get(Person, enrico["id"]))
                self.assertIsNone(session.get(PersonAccountLink, 102))
                self.assertIsNone(session.get(PersonAccountLink, 6291662))
                self.assertEqual(session.get(AccountMetadata, 102).role, AccountRole.UNCLASSIFIED)

    def test_get_people_gracefully_degrades_when_firefly_unreachable(self):
        with self._mock_firefly():
            self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [{"firefly_account_id": 6291662, "account_type": "liability"}],
                },
            )

        with patch(
            "app.services.people.firefly_client.get_all_liability_accounts",
            new=AsyncMock(side_effect=httpx2.ConnectError("Firefly down")),
        ):
            res = self.client.get("/api/v1/people")
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertEqual(len(body), 1)
            self.assertFalse(body[0]["firefly_enriched"])
            link = body[0]["accounts"][0]
            self.assertEqual(link["firefly_account_id"], 6291662)
            self.assertEqual(link["currency_code"], "EUR")
            self.assertIsNone(link["account_name"])
            self.assertIsNone(link["active"])
            self.assertIsNone(link["current_balance"])

    def test_downstream_boundary_helpers(self):
        with self._mock_firefly():
            enrico = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                        {"firefly_account_id": 6291663, "account_type": "liability"},
                    ],
                },
            ).json()
            martina = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Martina Puccio",
                    "accounts": [
                        {"firefly_account_id": 101, "account_type": "expense"},
                    ],
                },
            ).json()
            alberto = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Alberto Cacicia",
                    "accounts": [
                        {"firefly_account_id": 6291689, "account_type": "liability"},
                    ],
                },
            ).json()

        with Session(self.engine) as session:
            eur_link = get_person_account_for_currency(
                session, enrico["id"], PersonAccountType.LIABILITY, "eur"
            )
            self.assertIsNotNone(eur_link)
            self.assertEqual(eur_link.firefly_account_id, 6291662)

            usd_link = get_person_account_for_currency(
                session, enrico["id"], PersonAccountType.LIABILITY, "USD"
            )
            self.assertIsNotNone(usd_link)
            self.assertEqual(usd_link.firefly_account_id, 6291663)

            self.assertIsNone(
                get_person_account_for_currency(
                    session, enrico["id"], PersonAccountType.LIABILITY, "GBP"
                )
            )
            self.assertIsNone(
                get_person_account_for_currency(
                    session, martina["id"], PersonAccountType.LIABILITY, "EUR"
                )
            )

            eur_liabilities = list_people_with_account_type(
                session, PersonAccountType.LIABILITY, "eur"
            )
            self.assertEqual(
                [(p.id, link.firefly_account_id) for p, link in eur_liabilities],
                [(alberto["id"], 6291689), (enrico["id"], 6291662)],
            )

    def test_smart_suggest_grouping_exclusions_attach_and_slot_conflicts(self):
        with Session(self.engine) as session:
            # Existing person Enrico Casella with EUR liability already linked
            enrico = Person(display_name="Enrico Casella", normalized_name="enrico casella")
            session.add(enrico)
            session.commit()
            session.refresh(enrico)
            enrico_id = enrico.id
            session.add(
                PersonAccountLink(
                    firefly_account_id=6291662,
                    person_id=enrico_id,
                    account_type=PersonAccountType.LIABILITY,
                    currency_code="EUR",
                )
            )
            # Refund mapping liability must be excluded
            session.add(RefundAccountMapping(liability_account_id=6291688, store_account_id=50))
            # Legacy unlinked Person expense account (included even without IOU/Margins)
            session.add(AccountMetadata(firefly_account_id=201, role=AccountRole.PERSON))
            # Non-person classified expense account colliding with IOU name (must be excluded)
            session.add(
                AccountMetadata(
                    firefly_account_id=202,
                    role=AccountRole.SERVICE,
                    category="Subscriptions",
                )
            )
            # CompanyAccountLink without AccountMetadata override (must be excluded)
            comp = Company(name="SomeChain")
            session.add(comp)
            session.commit()
            session.refresh(comp)
            session.add(CompanyAccountLink(firefly_account_id=203, company_id=comp.id))
            session.commit()

        self.firefly_accounts = {
            # Already linked to Enrico -> excluded
            6291662: {
                "id": "6291662",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # Attach to Enrico (USD slot free)
            6291663: {
                "id": "6291663",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Enrico Casella USD",
                    "active": True,
                    "currency_code": "USD",
                    "liability_type": "debt",
                },
            },
            # Attach to Enrico (EUR revenue slot free)
            6291777: {
                "id": "6291777",
                "attributes": {
                    "type": "revenue",
                    "name": "Margins Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # Attach to Enrico (EUR liability slot CONFLICT because 6291662 already linked)
            6291779: {
                "id": "6291779",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU: Enrico Casella",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # Create new: Christian Colletti ("Margins:" + "IOU ")
            6291588: {
                "id": "6291588",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Christian Colletti",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            6291589: {
                "id": "6291589",
                "attributes": {
                    "type": "revenue",
                    "name": "Margins: Christian Colletti",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # Create new: Martina Puccio (Expense + IOU + Margins)
            101: {
                "id": "101",
                "attributes": {
                    "type": "expense",
                    "name": "Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            6291689: {
                "id": "6291689",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            6291692: {
                "id": "6291692",
                "attributes": {
                    "type": "revenue",
                    "name": "Margins Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # Create new: Marco Rossi (legacy AccountRole.PERSON without IOU/Margins)
            201: {
                "id": "201",
                "attributes": {
                    "type": "expense",
                    "name": "Marco Rossi",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # Create new: Duplicato Test (intra-group EUR liability conflict)
            6291901: {
                "id": "6291901",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Duplicato Test",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            6291902: {
                "id": "6291902",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU: Duplicato Test",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # Exclusions:
            # - Refund mapping liability
            6291688: {
                "id": "6291688",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Refund Mapped",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # - Liability starting with Refund
            6291910: {
                "id": "6291910",
                "attributes": {
                    "type": "liabilities",
                    "name": "Refunds Apple",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # - Loan liability
            6291575: {
                "id": "6291575",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Revolut Loan",
                    "active": True,
                    "currency_code": "EUR",
                    "liability_type": "loan",
                },
            },
            # - Inactive account
            6291911: {
                "id": "6291911",
                "attributes": {
                    "type": "liabilities",
                    "name": "IOU Inactive Friend",
                    "active": False,
                    "currency_code": "EUR",
                    "liability_type": "debt",
                },
            },
            # - Unrelated unclassified store expense
            301: {
                "id": "301",
                "attributes": {
                    "type": "expense",
                    "name": "Esselunga",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # - Non-person classified expense colliding in name with Christian Colletti
            202: {
                "id": "202",
                "attributes": {
                    "type": "expense",
                    "name": "Christian Colletti",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
            # - Chain-linked expense colliding in name with Martina Puccio
            203: {
                "id": "203",
                "attributes": {
                    "type": "expense",
                    "name": "Martina Puccio",
                    "active": True,
                    "currency_code": "EUR",
                },
            },
        }

        with self._mock_firefly():
            res = self.client.get("/api/v1/people/suggestions")
            self.assertEqual(res.status_code, 200, res.text)
            suggestions = res.json()

        # Sorted: attach_existing first, then create_new alphabetically
        self.assertEqual(
            [(s["mode"], s["suggested_name"]) for s in suggestions],
            [
                ("attach_existing", "Enrico Casella"),
                ("create_new", "Christian Colletti"),
                ("create_new", "Duplicato Test"),
                ("create_new", "Marco Rossi"),
                ("create_new", "Martina Puccio"),
            ],
        )

        # Enrico attach_existing: 3 unlinked accounts, EUR liability flagged as slot conflict
        enrico_sug = suggestions[0]
        self.assertEqual(enrico_sug["existing_person_id"], enrico_id)
        enrico_by_id = {a["firefly_account_id"]: a for a in enrico_sug["accounts"]}
        self.assertEqual(set(enrico_by_id.keys()), {6291663, 6291777, 6291779})
        self.assertFalse(enrico_by_id[6291663]["slot_conflict"])
        self.assertIsNone(enrico_by_id[6291663]["conflict_kind"])
        self.assertTrue(enrico_by_id[6291663]["selected_by_default"])
        self.assertFalse(enrico_by_id[6291777]["slot_conflict"])
        self.assertIsNone(enrico_by_id[6291777]["conflict_kind"])
        self.assertTrue(enrico_by_id[6291777]["selected_by_default"])
        self.assertTrue(enrico_by_id[6291779]["slot_conflict"])
        self.assertEqual(enrico_by_id[6291779]["conflict_kind"], "existing_person_slot")
        self.assertFalse(enrico_by_id[6291779]["selected_by_default"])
        self.assertIsNotNone(enrico_by_id[6291779]["conflict_reason"])

        # Christian Colletti: excluded 202 (service) -> only 6291588 & 6291589
        christian_sug = suggestions[1]
        self.assertEqual(
            [a["firefly_account_id"] for a in christian_sug["accounts"]],
            [6291588, 6291589],
        )

        # Duplicato Test: intra-group conflict on second EUR liability
        dup_sug = suggestions[2]
        self.assertEqual(len(dup_sug["accounts"]), 2)
        self.assertFalse(dup_sug["accounts"][0]["slot_conflict"])
        self.assertIsNone(dup_sug["accounts"][0]["conflict_kind"])
        self.assertTrue(dup_sug["accounts"][0]["selected_by_default"])
        self.assertTrue(dup_sug["accounts"][1]["slot_conflict"])
        self.assertEqual(dup_sug["accounts"][1]["conflict_kind"], "duplicate_in_group")
        self.assertFalse(dup_sug["accounts"][1]["selected_by_default"])

        # Martina Puccio: excluded 203 (chain) -> expense 101 + IOU 6291689 + Margins 6291692
        martina_sug = suggestions[4]
        self.assertEqual(
            [a["firefly_account_id"] for a in martina_sug["accounts"]],
            [101, 6291689, 6291692],
        )

        # Read-only invariant: zero DB writes performed
        with Session(self.engine) as session:
            self.assertEqual(len(session.exec(select(Person)).all()), 1)
            self.assertEqual(len(session.exec(select(PersonAccountLink)).all()), 1)

    def test_smart_suggest_returns_502_when_firefly_unreachable(self):
        with patch(
            "app.services.people.firefly_client.get_all_expense_accounts",
            new=AsyncMock(side_effect=httpx2.ConnectError("offline")),
        ):
            res = self.client.get("/api/v1/people/suggestions")
            self.assertEqual(res.status_code, 502)

    def test_validation_edges_relink_unlink_and_write_perf(self):
        with self._mock_firefly():
            # Non-positive firefly_account_id fails fast with 422
            bad_id = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Bad Id",
                    "accounts": [{"firefly_account_id": 0, "account_type": "liability"}],
                },
            )
            self.assertEqual(bad_id.status_code, 422)

            # Duplicate firefly_account_id in same create/bulk payload -> 400
            dup_in_req = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                    ],
                },
            )
            self.assertEqual(dup_in_req.status_code, 400)

            # Intra-batch (account_type, currency_code) slot conflict -> 409
            dup_batch_slot = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "accounts": [
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                        {"firefly_account_id": 6291689, "account_type": "liability"},
                    ],
                },
            )
            self.assertEqual(dup_batch_slot.status_code, 409)

        # Create multi-account person and assert 0 full-directory sweeps occur on write path
        with self._mock_firefly():
            created = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Enrico Casella",
                    "notes": "Shared",
                    "accounts": [
                        {"firefly_account_id": 6291662, "account_type": "liability"},
                        {"firefly_account_id": 6291663, "account_type": "liability"},
                        {"firefly_account_id": 6291777, "account_type": "revenue"},
                    ],
                },
            )
            self.assertEqual(created.status_code, 201, created.text)
            self.assertEqual(len(created.json()["accounts"]), 3)
            self.assertEqual(people_firefly_client.get_all_expense_accounts.await_count, 0)
            self.assertEqual(people_firefly_client.get_all_liability_accounts.await_count, 0)
            self.assertEqual(people_firefly_client.get_all_revenue_accounts.await_count, 0)

            enrico_id = created.json()["id"]
            martina_id = self.client.post(
                "/api/v1/people", json={"display_name": "Martina Puccio"}
            ).json()["id"]

            # Re-link account already owned by the SAME person -> 409 ("already linked to this person")
            relink_same = self.client.post(
                f"/api/v1/people/{enrico_id}/accounts",
                json={"firefly_account_id": 6291662, "account_type": "liability"},
            )
            self.assertEqual(relink_same.status_code, 409)
            self.assertIn("this person", relink_same.json()["detail"])

            # DELETE account owned by ANOTHER person -> 404
            del_wrong_owner = self.client.delete(
                f"/api/v1/people/{martina_id}/accounts/6291662"
            )
            self.assertEqual(del_wrong_owner.status_code, 404)

            # Unlink non-expense (liability) keeps unrelated AccountMetadata untouched
            with Session(self.engine) as session:
                session.add(AccountMetadata(firefly_account_id=101, role=AccountRole.SERVICE))
                session.commit()
            self.assertEqual(
                self.client.delete(
                    f"/api/v1/people/{enrico_id}/accounts/6291662"
                ).status_code,
                204,
            )
            with Session(self.engine) as session:
                self.assertEqual(session.get(AccountMetadata, 101).role, AccountRole.SERVICE)

            # PATCH with explicit display_name=null -> 400; omitted notes preserves existing notes
            self.assertEqual(
                self.client.patch(
                    f"/api/v1/people/{enrico_id}",
                    json={"display_name": None},
                ).status_code,
                400,
            )
            patched = self.client.patch(
                f"/api/v1/people/{enrico_id}",
                json={"display_name": "Enrico C."},
            )
            self.assertEqual(patched.status_code, 200)
            self.assertEqual(patched.json()["notes"], "Shared")

        # ValueError from Firefly malformed JSON on link -> 502
        with patch(
            "app.services.people.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=ValueError("invalid json")),
        ):
            r_json = self.client.post(
                f"/api/v1/people/{martina_id}/accounts",
                json={"firefly_account_id": 101, "account_type": "expense"},
            )
            self.assertEqual(r_json.status_code, 502)

    def test_candidate_name_suffix_case_and_type_decorator(self):
        # Preserve Titlecase 3-letter surname even when matching currency token; strip uppercase ISO token
        self.assertEqual(
            extract_person_candidate_name("IOU Anna Ron", PersonAccountType.LIABILITY, "RON"),
            "Anna Ron",
        )
        self.assertEqual(
            extract_person_candidate_name("IOU Anna Ron RON", PersonAccountType.LIABILITY, "RON"),
            "Anna Ron",
        )

        # PersonAccountTypeDecorator deserializes case-insensitively and rejects invalid strings
        dec = PersonAccountTypeDecorator()
        self.assertEqual(dec.process_result_value("LIABILITY", None), PersonAccountType.LIABILITY)
        with self.assertRaises(ValueError):
            dec.process_result_value("unknown", None)

    def test_coherence_with_companies_assignment_and_legacy_company_links(self):
        with Session(self.engine) as session:
            comp = Company(name="Esselunga")
            session.add(comp)
            session.commit()
            session.refresh(comp)
            comp_id = comp.id
            # Legacy CompanyAccountLink without AccountMetadata override
            session.add(CompanyAccountLink(firefly_account_id=101, company_id=comp_id))
            session.commit()

        # Linking expense 101 to Person clears legacy CompanyAccountLink so company store_count drops to 0
        with self._mock_firefly():
            martina = self.client.post(
                "/api/v1/people",
                json={
                    "display_name": "Martina Puccio",
                    "accounts": [{"firefly_account_id": 101, "account_type": "expense"}],
                },
            )
            self.assertEqual(martina.status_code, 201)

        with Session(self.engine) as session:
            self.assertIsNone(session.get(CompanyAccountLink, 101))
        companies = self.client.get("/api/v1/companies/").json()
        self.assertEqual(companies[0]["store_count"], 0)

        # Assigning a company via PUT /companies/accounts/101/company removes EXPENSE PersonAccountLink
        with patch(
            "app.api.v1.companies.firefly_client.get_expense_account",
            new=AsyncMock(
                return_value={
                    "id": "101",
                    "attributes": {"type": "expense", "name": "Martina Puccio", "active": True},
                }
            ),
        ):
            assign_res = self.client.put(
                "/api/v1/companies/accounts/101/company",
                json={"company_id": comp_id},
            )
            self.assertEqual(assign_res.status_code, 200, assign_res.text)

        with Session(self.engine) as session:
            self.assertIsNone(session.get(PersonAccountLink, 101))
            self.assertEqual(session.get(AccountMetadata, 101).role, AccountRole.CHAIN)

    def test_delete_person_blocked_by_shared_subscription_membership_409(self):
        with self._mock_firefly():
            martina = self.client.post(
                "/api/v1/people", json={"display_name": "Martina Puccio"}
            ).json()

        with Session(self.engine) as session:
            sub = SharedSubscription(
                slug="icloud",
                display_name="iCloud+",
                title_template="Abbonamento iCloud+ {month} {year}",
            )
            session.add(sub)
            session.flush()
            session.add(
                SharedSubscriptionMember(
                    subscription_id=sub.id,
                    person_id=martina["id"],
                    weight=1,
                    sort_order=0,
                )
            )
            session.commit()
            sub_id = sub.id

        blocked = self.client.delete(f"/api/v1/people/{martina['id']}")
        self.assertEqual(blocked.status_code, 409)
        self.assertIn("iCloud+", blocked.json()["detail"])

        # Removing membership unblocks deletion -> 204
        with Session(self.engine) as session:
            member = session.exec(
                select(SharedSubscriptionMember).where(
                    SharedSubscriptionMember.subscription_id == sub_id,
                    SharedSubscriptionMember.person_id == martina["id"],
                )
            ).first()
            session.delete(member)
            session.commit()

        ok = self.client.delete(f"/api/v1/people/{martina['id']}")
        self.assertEqual(ok.status_code, 204)


if __name__ == "__main__":
    unittest.main()

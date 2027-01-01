import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

import httpx2
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.core.database import configure_sqlite_pragmas, get_session
from app.main import app
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.services.shared_subscriptions import (
    ParticipantShare,
    compute_weighted_cents_shares,
    ensure_builtin_subscriptions,
    format_subscription_title,
    plan_mixed_payment,
    save_subscription_config,
)


def _member_share(
    person_id: int,
    name: str,
    amount_cents: int,
    *,
    weight: int = 1,
    dest_id: int = 0,
    is_rounding_recipient: bool = False,
) -> ParticipantShare:
    return ParticipantShare(
        recipient_key=f"person:{person_id}",
        person_id=person_id,
        display_name=name,
        weight=weight,
        amount_cents=amount_cents,
        is_rounding_recipient=is_rounding_recipient,
        destination_account_id=dest_id or (6000 + person_id),
        destination_account_name=f"IOU {name}",
        is_self=False,
    )


def _self_share(
    amount_cents: int,
    *,
    weight: int = 1,
    dest_id: int = 64,
    dest_name: str = "Apple",
    is_rounding_recipient: bool = True,
) -> ParticipantShare:
    return ParticipantShare(
        recipient_key="self",
        person_id=None,
        display_name="You",
        weight=weight,
        amount_cents=amount_cents,
        is_rounding_recipient=is_rounding_recipient,
        destination_account_id=dest_id,
        destination_account_name=dest_name,
        is_self=True,
    )


class SharedSubscriptionMathAndConfigTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        configure_sqlite_pragmas(self.engine, foreign_keys=True)
        SQLModel.metadata.create_all(self.engine)

    def tearDown(self):
        SQLModel.metadata.drop_all(self.engine)
        self.engine.dispose()

    def test_title_formatting_and_month_year_bounds(self):
        self.assertEqual(
            format_subscription_title("Abbonamento Spotify {month} {year}", 12, 2026),
            "Abbonamento Spotify Dicembre 2026",
        )
        self.assertEqual(
            format_subscription_title("Abbonamento iCloud+ {month} {year}", 1, 2027),
            "Abbonamento iCloud+ Gennaio 2027",
        )

        with self.assertRaises(HTTPException) as ctx:
            format_subscription_title("Abbonamento Spotify {month} {year}", 13, 2026)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_compute_weighted_cents_shares_spotify_icloud_relocation_and_edges(self):
        # Spotify: 20.99 € across 6 equal weights -> self 3.49 €, 5 friends 3.50 €
        unit, rem, shares = compute_weighted_cents_shares(
            total_cents=2099,
            weights=[("self", 1)] + [(f"person:{i}", 1) for i in range(1, 6)],
            rounding_recipient_key="self",
        )
        self.assertEqual(unit, 350)
        self.assertEqual(rem, 1)
        self.assertEqual(shares["self"], 349)
        self.assertTrue(all(shares[f"person:{i}"] == 350 for i in range(1, 6)))
        self.assertEqual(sum(shares.values()), 2099)

        # iCloud+: 9.99 € across self(1x), Martina(1x), Riccardo(2x) -> 2.49 / 2.50 / 5.00
        unit_i, rem_i, shares_i = compute_weighted_cents_shares(
            total_cents=999,
            weights=[("self", 1), ("person:1", 1), ("person:2", 2)],
            rounding_recipient_key="self",
        )
        self.assertEqual(unit_i, 250)
        self.assertEqual(rem_i, 1)
        self.assertEqual(shares_i, {"self": 249, "person:1": 250, "person:2": 500})

        # Relocating -0.01 € to Riccardo (2x weight) gives 4.99 € for Riccardo & 2.50 € self
        _, _, shifted = compute_weighted_cents_shares(
            total_cents=999,
            weights=[("self", 1), ("person:1", 1), ("person:2", 2)],
            rounding_recipient_key="person:2",
        )
        self.assertEqual(shifted, {"self": 250, "person:1": 250, "person:2": 499})

        # Evenly divisible total -> remainder 0
        _, rem_even, shares_even = compute_weighted_cents_shares(
            total_cents=1000,
            weights=[("self", 1), ("person:1", 1), ("person:2", 2)],
            rounding_recipient_key="self",
        )
        self.assertEqual(rem_even, 0)
        self.assertEqual(shares_even, {"self": 250, "person:1": 250, "person:2": 500})

        # Degenerate weights or rounding target rejected with 400
        with self.assertRaises(HTTPException):
            compute_weighted_cents_shares(
                total_cents=999,
                weights=[("self", 1), ("person:1", 0)],
                rounding_recipient_key="person:1",
            )
        with self.assertRaises(HTTPException):
            compute_weighted_cents_shares(
                total_cents=1,
                weights=[("self", 1), ("person:1", 1)],
                rounding_recipient_key="self",
            )

    def test_plan_mixed_payment_all_regimes_and_option_a_bill(self):
        self_s = _self_share(249)
        martina = _member_share(1, "Martina Puccio", 250, dest_id=6291689)
        riccardo = _member_share(2, "Riccardo", 500, weight=2, dest_id=6291683)
        common_kwargs = dict(
            self_share=self_s,
            member_shares=[martina, riccardo],
            credit_asset_account_id=62,
            credit_asset_account_name="Apple App Store Balance",
            fallback_asset_account_id=1,
            fallback_asset_account_name="Revolut",
            personal_category_name="Subscriptions",
            member_category_name="Purchase for others",
            personal_tags=["Subscription", "Apple"],
            member_tags=["Splitwise", "Apple"],
            bill_id=7,
        )

        # 1) Zero credit -> single card TX
        groups_0, warn_0 = plan_mixed_payment(credit_cents=0, **common_kwargs)
        self.assertEqual(warn_0, [])
        self.assertEqual(len(groups_0), 1)
        self.assertEqual(groups_0[0].role, "card")
        self.assertEqual(groups_0[0].total_cents, 999)
        self.assertEqual([sp.bill_id for sp in groups_0[0].splits], [7, None, None])

        # 2) Partial credit <= self share (1.00 €) -> splits self across both TXs with Bill on BOTH (Option A)
        groups_100, warn_100 = plan_mixed_payment(credit_cents=100, **common_kwargs)
        self.assertEqual(warn_100, [])
        self.assertEqual(len(groups_100), 2)
        credit_tx, card_tx = groups_100
        self.assertEqual(credit_tx.role, "credit")
        self.assertEqual(credit_tx.total_cents, 100)
        self.assertEqual(len(credit_tx.splits), 1)
        self.assertEqual(credit_tx.splits[0].amount_cents, 100)
        self.assertEqual(credit_tx.splits[0].bill_id, 7)

        self.assertEqual(card_tx.role, "card")
        self.assertEqual(card_tx.total_cents, 899)
        self.assertEqual(
            [(sp.display_name, sp.amount_cents, sp.bill_id) for sp in card_tx.splits],
            [("You", 149, 7), ("Martina Puccio", 250, None), ("Riccardo", 500, None)],
        )

        # 3) Partial credit == self share (2.49 €) -> clean 1 split in credit, friends in card
        groups_249, warn_249 = plan_mixed_payment(credit_cents=249, **common_kwargs)
        self.assertEqual(warn_249, [])
        self.assertEqual(len(groups_249[0].splits), 1)
        self.assertEqual(groups_249[0].splits[0].amount_cents, 249)
        self.assertEqual(len(groups_249[1].splits), 2)

        # 4) Partial credit > self share with whole friend subset (3.50 € -> Martina 2.50 + self 1.00 on credit)
        groups_350, warn_350 = plan_mixed_payment(credit_cents=350, **common_kwargs)
        self.assertEqual(warn_350, [])
        self.assertEqual(
            [(sp.display_name, sp.amount_cents, sp.bill_id) for sp in groups_350[0].splits],
            [("You", 100, 7), ("Martina Puccio", 250, None)],
        )
        self.assertEqual(
            [(sp.display_name, sp.amount_cents, sp.bill_id) for sp in groups_350[1].splits],
            [("You", 149, 7), ("Riccardo", 500, None)],
        )

        # 5) Credit matches sum of whole friends exactly (7.50 € -> Martina + Riccardo on credit, You on card)
        groups_750, warn_750 = plan_mixed_payment(credit_cents=750, **common_kwargs)
        self.assertEqual(warn_750, [])
        self.assertEqual(
            [(sp.display_name, sp.amount_cents) for sp in groups_750[0].splits],
            [("Martina Puccio", 250), ("Riccardo", 500)],
        )
        self.assertEqual(
            [(sp.display_name, sp.amount_cents, sp.bill_id) for sp in groups_750[1].splits],
            [("You", 249, 7)],
        )

        # 6) 100% credit -> single credit TX
        groups_full, warn_full = plan_mixed_payment(credit_cents=999, **common_kwargs)
        self.assertEqual(warn_full, [])
        self.assertEqual(len(groups_full), 1)
        self.assertEqual(groups_full[0].role, "credit")
        self.assertEqual(groups_full[0].total_cents, 999)

        # 7) Edge case forcing a member share split (self=200, friend=500, credit=300)
        groups_edge, warn_edge = plan_mixed_payment(
            self_share=_self_share(200),
            member_shares=[_member_share(1, "Enrico", 500)],
            credit_cents=300,
            credit_asset_account_id=62,
            credit_asset_account_name="Apple Balance",
            fallback_asset_account_id=1,
            fallback_asset_account_name="Card",
            personal_category_name="Subscriptions",
            member_category_name="Purchase for others",
            personal_tags=[],
            member_tags=[],
            bill_id=None,
        )
        self.assertEqual(len(warn_edge), 1)
        self.assertEqual(warn_edge[0].code, "member_share_split")
        self.assertEqual(groups_edge[0].total_cents, 300)
        self.assertEqual(groups_edge[1].total_cents, 400)
        self.assertEqual(
            [(sp.display_name, sp.amount_cents) for sp in groups_edge[0].splits],
            [("You", 200), ("Enrico", 100)],
        )
        self.assertEqual(
            [(sp.display_name, sp.amount_cents) for sp in groups_edge[1].splits],
            [("Enrico", 400)],
        )

        # 8) Same source ID for credit & fallback rejected -> 400
        with self.assertRaises(HTTPException) as ctx:
            plan_mixed_payment(
                credit_cents=100,
                **{**common_kwargs, "fallback_asset_account_id": 62},
            )
        self.assertEqual(ctx.exception.status_code, 400)

    async def test_ensure_builtin_slots_and_save_config_validation(self):
        with Session(self.engine) as session:
            # First access seeds empty unconfigured spotify & icloud idempotently
            first = ensure_builtin_subscriptions(session)
            second = ensure_builtin_subscriptions(session)
            self.assertEqual([s.slug for s in first], ["spotify", "icloud"])
            self.assertEqual([s.slug for s in second], ["spotify", "icloud"])
            self.assertEqual(first[0].total_amount_cents, 0)
            self.assertEqual(first[0].default_month_offset, 0)
            self.assertFalse(first[0].supports_mixed_credit)
            self.assertEqual(first[1].default_month_offset, 1)
            self.assertTrue(first[1].supports_mixed_credit)

            martina = Person(display_name="Martina Puccio", normalized_name="martina puccio")
            usd_only = Person(display_name="Enrico USD", normalized_name="enrico usd")
            session.add_all([martina, usd_only])
            session.flush()
            session.add_all(
                [
                    PersonAccountLink(
                        firefly_account_id=6291689,
                        person_id=martina.id,
                        account_type=PersonAccountType.LIABILITY,
                        currency_code="EUR",
                    ),
                    PersonAccountLink(
                        firefly_account_id=6291663,
                        person_id=usd_only.id,
                        account_type=PersonAccountType.LIABILITY,
                        currency_code="USD",
                    ),
                ]
            )
            session.commit()
            martina_id = martina.id
            usd_only_id = usd_only.id

        async def get_account_by_id(account_id: int, expected_type=None):
            if account_id == 64 and expected_type == "expense":
                return {"id": "64", "attributes": {"name": "Apple", "type": "expense"}}
            if account_id == 62 and expected_type == "asset":
                return {"id": "62", "attributes": {"name": "Apple Balance", "type": "asset"}}
            return None

        async def get_bill_by_id(bill_id: int):
            if bill_id == 7:
                return {"id": "7", "attributes": {"name": "iCloud+ with 2TB storage"}}
            return None

        with patch.multiple(
            "app.services.shared_subscriptions.firefly_client",
            get_account_by_id=AsyncMock(side_effect=get_account_by_id),
            get_bill_by_id=AsyncMock(side_effect=get_bill_by_id),
        ):
            with Session(self.engine) as session:
                saved = await save_subscription_config(
                    session,
                    "icloud",
                    currency_code="eur",
                    total_amount_cents=999,
                    self_weight=1,
                    default_rounding_target_person_id=martina_id,
                    personal_expense_account_id=64,
                    bill_id=7,
                    credit_asset_account_id=62,
                    personal_category_name=" Subscriptions ",
                    member_category_name="Purchase for others",
                    personal_tags=["Subscription", "Apple", "apple"],
                    member_tags=["Splitwise", "Apple"],
                    members=[(martina_id, 2)],
                )
                self.assertEqual(saved.currency_code, "EUR")
                self.assertEqual(saved.total_amount_cents, 999)
                self.assertEqual(saved.personal_category_name, "Subscriptions")
                self.assertEqual(saved.personal_tags, ["Subscription", "Apple"])
                self.assertEqual([(m.person_id, m.weight) for m in saved.members], [(martina_id, 2)])

                # Member lacking EUR IOU liability -> 409
                with self.assertRaises(HTTPException) as ctx_iou:
                    await save_subscription_config(
                        session,
                        "icloud",
                        currency_code="EUR",
                        total_amount_cents=999,
                        self_weight=1,
                        default_rounding_target_person_id=None,
                        personal_expense_account_id=64,
                        bill_id=7,
                        credit_asset_account_id=62,
                        personal_category_name=None,
                        member_category_name=None,
                        personal_tags=[],
                        member_tags=[],
                        members=[(usd_only_id, 1)],
                    )
                self.assertEqual(ctx_iou.exception.status_code, 409)

                # Credit account rejected on Spotify -> 400
                with self.assertRaises(HTTPException) as ctx_credit:
                    await save_subscription_config(
                        session,
                        "spotify",
                        currency_code="EUR",
                        total_amount_cents=2099,
                        self_weight=1,
                        default_rounding_target_person_id=None,
                        personal_expense_account_id=64,
                        bill_id=None,
                        credit_asset_account_id=62,
                        personal_category_name=None,
                        member_category_name=None,
                        personal_tags=[],
                        member_tags=[],
                        members=[(martina_id, 1)],
                    )
                self.assertEqual(ctx_credit.exception.status_code, 400)

                # Missing Firefly bill -> 404
                with self.assertRaises(HTTPException) as ctx_bill:
                    await save_subscription_config(
                        session,
                        "icloud",
                        currency_code="EUR",
                        total_amount_cents=999,
                        self_weight=1,
                        default_rounding_target_person_id=None,
                        personal_expense_account_id=64,
                        bill_id=999,
                        credit_asset_account_id=62,
                        personal_category_name=None,
                        member_category_name=None,
                        personal_tags=[],
                        member_tags=[],
                        members=[],
                    )
                self.assertEqual(ctx_bill.exception.status_code, 404)

        # Firefly outage during config save -> 502
        with patch(
            "app.services.shared_subscriptions.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=httpx2.ConnectError("offline")),
        ):
            with Session(self.engine) as session:
                with self.assertRaises(HTTPException) as ctx_502:
                    await save_subscription_config(
                        session,
                        "icloud",
                        currency_code="EUR",
                        total_amount_cents=999,
                        self_weight=1,
                        default_rounding_target_person_id=None,
                        personal_expense_account_id=64,
                        bill_id=None,
                        credit_asset_account_id=None,
                        personal_category_name=None,
                        member_category_name=None,
                        personal_tags=[],
                        member_tags=[],
                        members=[],
                    )
                self.assertEqual(ctx_502.exception.status_code, 502)


class SharedSubscriptionApiTests(unittest.TestCase):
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
            self.people_ids: dict[str, int] = {}
            people_specs = [
                ("Martina Puccio", 6291689),
                ("Riccardo", 6291683),
                ("Davide Lauricella", 6291695),
                ("Enrico Casella", 6291662),
                ("Marco", 6291680),
            ]
            for name, liab_id in people_specs:
                p = Person(display_name=name, normalized_name=name.lower())
                session.add(p)
                session.flush()
                session.add(
                    PersonAccountLink(
                        firefly_account_id=liab_id,
                        person_id=p.id,
                        account_type=PersonAccountType.LIABILITY,
                        currency_code="EUR",
                    )
                )
                self.people_ids[name] = p.id
            session.commit()

        self.firefly_accounts = {
            53: {"id": "53", "attributes": {"type": "expense", "name": "Spotify"}},
            64: {"id": "64", "attributes": {"type": "expense", "name": "Apple"}},
            62: {
                "id": "62",
                "attributes": {
                    "type": "asset",
                    "name": "Apple App Store Balance",
                    "current_balance": "1.00",
                },
            },
            1: {"id": "1", "attributes": {"type": "asset", "name": "Revolut", "current_balance": "200.00"}},
            2: {"id": "2", "attributes": {"type": "asset", "name": "Fineco", "current_balance": "500.00"}},
            6291689: {"id": "6291689", "attributes": {"type": "liabilities", "name": "IOU Martina Puccio"}},
            6291683: {"id": "6291683", "attributes": {"type": "liabilities", "name": "IOU Riccardo"}},
            6291695: {"id": "6291695", "attributes": {"type": "liabilities", "name": "IOU Davide Lauricella"}},
            6291662: {"id": "6291662", "attributes": {"type": "liabilities", "name": "IOU Enrico Casella"}},
            6291680: {"id": "6291680", "attributes": {"type": "liabilities", "name": "IOU Marco"}},
        }
        self.firefly_bills = {
            3: {"id": "3", "attributes": {"name": "Spotify Family"}},
            7: {"id": "7", "attributes": {"name": "iCloud+ with 2TB storage"}},
        }

    def tearDown(self):
        app.dependency_overrides.clear()
        SQLModel.metadata.drop_all(self.engine)
        self.engine.dispose()

    def _mock_firefly(
        self,
        *,
        search_results=None,
        create_side_effect=None,
    ):
        accounts = self.firefly_accounts
        bills = self.firefly_bills

        async def get_account_by_id(account_id: int, expected_type=None):
            acc = accounts.get(account_id)
            if not acc:
                return None
            acc_type = (acc.get("attributes") or {}).get("type")
            if expected_type and acc_type != expected_type:
                return None
            return acc

        def by_type(acc_type: str):
            return [a for a in accounts.values() if (a.get("attributes") or {}).get("type") == acc_type]

        async def get_bill_by_id(bill_id: int):
            return bills.get(bill_id)

        if create_side_effect is None:
            tx_counter = 1000

            async def create_transaction(payload):
                nonlocal tx_counter
                tx_counter += 1
                return {"data": {"id": str(tx_counter), "attributes": payload}}

            create_mock = AsyncMock(side_effect=create_transaction)
        else:
            create_mock = AsyncMock(side_effect=create_side_effect)

        return patch.multiple(
            "app.services.shared_subscriptions.firefly_client",
            get_account_by_id=AsyncMock(side_effect=get_account_by_id),
            get_all_expense_accounts=AsyncMock(side_effect=lambda: by_type("expense")),
            get_all_asset_accounts=AsyncMock(side_effect=lambda: by_type("asset")),
            get_all_liability_accounts=AsyncMock(side_effect=lambda: by_type("liabilities")),
            get_all_bills=AsyncMock(return_value=list(bills.values())),
            get_bill_by_id=AsyncMock(side_effect=get_bill_by_id),
            search_transactions=AsyncMock(
                return_value={"data": search_results if search_results is not None else []}
            ),
            create_transaction=create_mock,
        )

    def test_list_unconfigured_and_graceful_firefly_degradation(self):
        with self._mock_firefly():
            from app.services.shared_subscriptions import firefly_client as ss_firefly

            res = self.client.get("/api/v1/shared-subscriptions")
            self.assertEqual(res.status_code, 200)
            items = res.json()
            self.assertEqual([s["slug"] for s in items], ["spotify", "icloud"])
            self.assertFalse(items[0]["is_configured"])
            self.assertFalse(items[1]["is_configured"])
            self.assertIn("Monthly total amount is not configured", items[0]["missing_config_reasons"])
            self.assertEqual(self.client.get("/api/v1/shared-subscriptions/unknown").status_code, 404)

            # Configure Spotify then verify PUT does not redundantly sweep expense directory or re-fetch bill
            put_res = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 53,
                    "bill_id": 3,
                    "personal_category_name": "Subscriptions",
                    "member_category_name": "Purchase for others",
                    "personal_tags": ["Subscription", "Spotify"],
                    "member_tags": ["Splitwise", "Spotify"],
                    "members": [{"person_id": self.people_ids["Martina Puccio"], "weight": 1}],
                },
            )
            self.assertEqual(put_res.status_code, 200, put_res.text)
            self.assertEqual(put_res.json()["personal_expense_account_name"], "Spotify")
            self.assertEqual(put_res.json()["bill_name"], "Spotify Family")
            ss_firefly.get_all_expense_accounts.assert_not_called()
            ss_firefly.get_all_bills.assert_not_called()

        with patch(
            "app.services.shared_subscriptions.firefly_client.get_account_by_id",
            new=AsyncMock(side_effect=httpx2.ConnectError("offline")),
        ):
            offline = self.client.get("/api/v1/shared-subscriptions/spotify")
            self.assertEqual(offline.status_code, 200)
            body = offline.json()
            self.assertFalse(body["firefly_enriched"])
            self.assertIsNone(body["personal_expense_account_name"])
            self.assertTrue(body["is_configured"])

    def test_preview_overrides_rounding_shift_and_live_duplicate_check(self):
        with self._mock_firefly():
            self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 53,
                    "bill_id": 3,
                    "personal_category_name": "Subscriptions",
                    "member_category_name": "Purchase for others",
                    "personal_tags": ["Subscription", "Spotify"],
                    "member_tags": ["Splitwise", "Spotify"],
                    "members": [
                        {"person_id": self.people_ids[n], "weight": 1}
                        for n in (
                            "Martina Puccio",
                            "Riccardo",
                            "Davide Lauricella",
                            "Enrico Casella",
                            "Marco",
                        )
                    ],
                },
            )

            # Standard preview
            prev = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-02",
                    "charge_time": "09:30",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 0,
                },
            )
            self.assertEqual(prev.status_code, 200, prev.text)
            pdata = prev.json()
            self.assertEqual(pdata["description"], "Abbonamento Spotify Dicembre 2026")
            self.assertEqual(pdata["charge_timestamp"], "2026-12-02T09:30:00")
            self.assertEqual(pdata["remainder_cents"], 1)
            self.assertIsNone(pdata["active_rounding_target_person_id"])
            self.assertEqual([s["amount_cents"] for s in pdata["shares"]], [349, 350, 350, 350, 350, 350])

            # One-off override + shift -0.01 to Martina (does NOT mutate saved config)
            martina_id = self.people_ids["Martina Puccio"]
            marco_id = self.people_ids["Marco"]
            override_prev = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-02",
                    "charge_time": "09:30",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "rounding_target_person_id": martina_id,
                    "override_total_amount_cents": 1999,
                    "member_overrides": [
                        {"person_id": self.people_ids["Martina Puccio"], "weight": 1},
                        {"person_id": self.people_ids["Riccardo"], "weight": 1},
                        {"person_id": self.people_ids["Davide Lauricella"], "weight": 1},
                        {"person_id": self.people_ids["Enrico Casella"], "weight": 1},
                        {"person_id": marco_id, "weight": 0},
                    ],
                },
            )
            self.assertEqual(override_prev.status_code, 200, override_prev.text)
            odata = override_prev.json()
            self.assertEqual(odata["active_rounding_target_person_id"], martina_id)
            self.assertEqual([(s["display_name"], s["amount_cents"]) for s in odata["shares"]], [
                ("You", 400),
                ("Martina Puccio", 399),
                ("Riccardo", 400),
                ("Davide Lauricella", 400),
                ("Enrico Casella", 400),
            ])
            # Saved config untouched
            sub_after = self.client.get("/api/v1/shared-subscriptions/spotify").json()
            self.assertEqual(sub_after["total_amount_cents"], 2099)
            self.assertEqual(len(sub_after["members"]), 5)

        # Duplicate detection surfaces exact group & ignores unrelated substring
        dup_hits = [
            {
                "id": "888",
                "attributes": {
                    "group_title": "Abbonamento Spotify Dicembre 2026 (extra)",
                    "transactions": [{"description": "Abbonamento Spotify Dicembre 2026 (extra)", "amount": "20.99", "date": "2026-12-02"}],
                },
            },
            {
                "id": "777",
                "attributes": {
                    "group_title": "Abbonamento Spotify Dicembre 2026",
                    "transactions": [
                        {"description": "Abbonamento Spotify Dicembre 2026", "amount": "3.49", "date": "2026-12-02", "source_name": "Revolut"},
                        {"description": "Abbonamento Spotify Dicembre 2026", "amount": "17.50", "date": "2026-12-02", "source_name": "Revolut"},
                    ],
                },
            },
        ]
        with self._mock_firefly(search_results=dup_hits):
            dup_prev = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-02",
                    "charge_time": "09:30",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                },
            ).json()
            self.assertTrue(dup_prev["requires_duplicate_confirmation"])
            self.assertEqual(len(dup_prev["duplicate_matches"]), 1)
            self.assertEqual(dup_prev["duplicate_matches"][0]["transaction_group_id"], 777)
            self.assertEqual(dup_prev["duplicate_matches"][0]["amount"], "20.99")

    def test_icloud_mixed_execute_duplicate_gate_partial_502_and_legacy_removal(self):
        martina_id = self.people_ids["Martina Puccio"]
        riccardo_id = self.people_ids["Riccardo"]

        with self._mock_firefly():
            self.client.put(
                "/api/v1/shared-subscriptions/icloud",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 999,
                    "self_weight": 1,
                    "personal_expense_account_id": 64,
                    "bill_id": 7,
                    "credit_asset_account_id": 62,
                    "personal_category_name": "Subscriptions",
                    "member_category_name": "Purchase for others",
                    "personal_tags": ["Subscription", "Apple", "iCloud"],
                    "member_tags": ["Splitwise", "Apple", "iCloud"],
                    "members": [
                        {"person_id": martina_id, "weight": 1},
                        {"person_id": riccardo_id, "weight": 2},
                    ],
                },
            )

            # Live credit balance exposed on GET
            sub_before = self.client.get("/api/v1/shared-subscriptions/icloud").json()
            self.assertEqual(sub_before["live_credit_balance_cents"], 100)

            # Mixed execute: 1.00 credit + 8.99 Revolut (#1)
            exec_res = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2026-12-30",
                    "charge_time": "10:15",
                    "billing_month": 1,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 100,
                },
            )
            self.assertEqual(exec_res.status_code, 201, exec_res.text)
            edata = exec_res.json()
            self.assertEqual(edata["transactions_created"], 2)
            self.assertEqual(edata["description"], "Abbonamento iCloud+ Gennaio 2027")
            self.assertEqual(edata["charge_timestamp"], "2026-12-30T10:15:00")
            self.assertEqual(
                [tx["firefly_transaction_id"] for tx in edata["created_transactions"]],
                [1001, 1002],
            )

            # Fallback card memory persisted
            sub_after = self.client.get("/api/v1/shared-subscriptions/icloud").json()
            self.assertEqual(sub_after["last_fallback_asset_account_id"], 1)
            self.assertEqual(sub_after["last_fallback_asset_account_name"], "Revolut")

            # Check exact Firefly payloads sent on create_transaction
            from app.services.shared_subscriptions import firefly_client as ss_ff

            self.assertEqual(ss_ff.create_transaction.await_count, 2)
            p1 = ss_ff.create_transaction.await_args_list[0].args[0]
            p2 = ss_ff.create_transaction.await_args_list[1].args[0]
            self.assertFalse(p1["apply_rules"])
            self.assertFalse(p1["error_if_duplicate_hash"])
            self.assertEqual(p1["transactions"][0]["date"], "2026-12-30T10:15:00")
            self.assertEqual(p1["transactions"][0]["amount"], "1.00")
            self.assertEqual(p1["transactions"][0]["source_id"], "62")
            self.assertEqual(p1["transactions"][0]["bill_id"], "7")

            self.assertFalse(p2["apply_rules"])
            self.assertEqual(p2["group_title"], "Abbonamento iCloud+ Gennaio 2027")
            self.assertEqual(
                [(sp["amount"], sp["destination_id"], sp.get("bill_id")) for sp in p2["transactions"]],
                [
                    ("1.49", "64", "7"),       # Option A: Bill on BOTH personal Apple splits
                    ("2.50", "6291689", None), # Martina IOU: no bill
                    ("5.00", "6291683", None), # Riccardo IOU: no bill
                ],
            )

            # 100% credit execute does NOT overwrite last_fallback_asset_account_id
            full_credit_res = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2027-01-30",
                    "charge_time": "10:15",
                    "billing_month": 2,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 2,
                    "credit_amount_cents": 999,
                },
            )
            self.assertEqual(full_credit_res.status_code, 201)
            self.assertEqual(full_credit_res.json()["transactions_created"], 1)
            self.assertEqual(
                self.client.get("/api/v1/shared-subscriptions/icloud").json()["last_fallback_asset_account_id"],
                1,
            )

        # Duplicate guard blocks with 409 unless allow_duplicate=True
        dup_hit = [
            {
                "id": "555",
                "attributes": {
                    "group_title": "Abbonamento iCloud+ Febbraio 2027",
                    "transactions": [
                        {"description": "Abbonamento iCloud+ Febbraio 2027", "amount": "9.99", "date": "2027-01-30"}
                    ],
                },
            }
        ]
        with self._mock_firefly(search_results=dup_hit):
            blocked = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2027-01-30",
                    "charge_time": "10:15",
                    "billing_month": 2,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 2,
                    "credit_amount_cents": 0,
                    "allow_duplicate": False,
                },
            )
            self.assertEqual(blocked.status_code, 409)

            allowed = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2027-01-30",
                    "charge_time": "10:15",
                    "billing_month": 2,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 2,
                    "credit_amount_cents": 0,
                    "allow_duplicate": True,
                },
            )
            self.assertEqual(allowed.status_code, 201)
            self.assertEqual(
                self.client.get("/api/v1/shared-subscriptions/icloud").json()["last_fallback_asset_account_id"],
                2,
            )

        # Partial failure: TX 1 succeeds (701), TX 2 fails -> 502 citing 701, fallback unchanged (stays 2)
        async def partial_fail(payload):
            if payload["transactions"][0]["source_id"] == "62":
                return {"data": {"id": "701"}}
            raise httpx2.ConnectError("card post timeout")

        with self._mock_firefly(create_side_effect=partial_fail):
            pfail = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2027-02-28",
                    "charge_time": "10:15",
                    "billing_month": 3,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 100,
                },
            )
            self.assertEqual(pfail.status_code, 502)
            self.assertIn("701", pfail.json()["detail"])
            self.assertEqual(
                self.client.get("/api/v1/shared-subscriptions/icloud").json()["last_fallback_asset_account_id"],
                2,
            )

        # Legacy family-plan-entry and meal-voucher-split endpoints removed -> 404/405
        openapi_paths = set(app.openapi()["paths"].keys())
        self.assertNotIn("/api/v1/workflows/family-plan-entry", openapi_paths)
        self.assertNotIn("/api/v1/workflows/meal-voucher-split", openapi_paths)
        self.assertIn(
            self.client.post("/api/v1/workflows/family-plan-entry", json={}).status_code,
            (404, 405),
        )
        self.assertIn(
            self.client.post("/api/v1/workflows/meal-voucher-split", json={}).status_code,
            (404, 405),
        )

    def test_config_and_plan_validation_guards_and_null_firefly_payloads(self):
        # 1. Preview & execute rejected on unconfigured slot
        with self._mock_firefly():
            for endpoint in ("preview", "execute"):
                unconf = self.client.post(
                    f"/api/v1/shared-subscriptions/spotify/{endpoint}",
                    json={
                        "charge_date": "2026-12-16",
                        "charge_time": "10:00",
                        "billing_month": 12,
                        "billing_year": 2026,
                        "fallback_asset_account_id": 1,
                        "credit_amount_cents": 0,
                    },
                )
                self.assertEqual(unconf.status_code, 400)

            # 2. Config validation errors (non-EUR, duplicate members, invalid rounding target, unknown person, missing Firefly account, wrong currency asset)
            bad_currency = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "USD",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 53,
                    "members": [],
                },
            )
            self.assertEqual(bad_currency.status_code, 400)

            dup_members = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 53,
                    "members": [
                        {"person_id": self.people_ids["Martina Puccio"], "weight": 1},
                        {"person_id": self.people_ids["Martina Puccio"], "weight": 2},
                    ],
                },
            )
            self.assertEqual(dup_members.status_code, 400)

            bad_rounding_target = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "default_rounding_target_person_id": self.people_ids["Riccardo"],
                    "personal_expense_account_id": 53,
                    "members": [{"person_id": self.people_ids["Martina Puccio"], "weight": 1}],
                },
            )
            self.assertEqual(bad_rounding_target.status_code, 400)

            unknown_person = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 53,
                    "members": [{"person_id": 999999, "weight": 1}],
                },
            )
            self.assertEqual(unknown_person.status_code, 404)

            missing_exp = self.client.put(
                "/api/v1/shared-subscriptions/spotify",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 2099,
                    "self_weight": 1,
                    "personal_expense_account_id": 999999,
                    "members": [],
                },
            )
            self.assertEqual(missing_exp.status_code, 404)

            self.firefly_accounts[77] = {
                "id": "77",
                "attributes": {"type": "asset", "name": "USD Card", "currency_code": "USD"},
            }
            wrong_credit_currency = self.client.put(
                "/api/v1/shared-subscriptions/icloud",
                json={
                    "currency_code": "EUR",
                    "total_amount_cents": 999,
                    "self_weight": 1,
                    "personal_expense_account_id": 64,
                    "credit_asset_account_id": 77,
                    "members": [],
                },
            )
            self.assertEqual(wrong_credit_currency.status_code, 400)

            # Configure Spotify & iCloud validly for planner/execute guard checks
            self.assertEqual(
                self.client.put(
                    "/api/v1/shared-subscriptions/spotify",
                    json={
                        "currency_code": "EUR",
                        "total_amount_cents": 2099,
                        "self_weight": 1,
                        "personal_expense_account_id": 53,
                        "members": [{"person_id": self.people_ids["Martina Puccio"], "weight": 1}],
                    },
                ).status_code,
                200,
            )
            self.assertEqual(
                self.client.put(
                    "/api/v1/shared-subscriptions/icloud",
                    json={
                        "currency_code": "EUR",
                        "total_amount_cents": 999,
                        "self_weight": 1,
                        "personal_expense_account_id": 64,
                        "credit_asset_account_id": 62,
                        "members": [{"person_id": self.people_ids["Martina Puccio"], "weight": 1}],
                    },
                ).status_code,
                200,
            )

            # 3. Credit on non-mixed subscription, missing fallback card, & override_self_weight=0 rounding fallback
            credit_on_spotify = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 100,
                },
            )
            self.assertEqual(credit_on_spotify.status_code, 400)

            missing_card = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "credit_amount_cents": 0,
                },
            )
            self.assertEqual(missing_card.status_code, 400)

            self_zero = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 0,
                    "override_self_weight": 0,
                },
            )
            self.assertEqual(self_zero.status_code, 200)
            self.assertEqual(
                self_zero.json()["active_rounding_target_person_id"],
                self.people_ids["Martina Puccio"],
            )

            # 4. strict_sources=True on /execute rejects missing fallback asset (404) & wrong-currency card (400)
            missing_src = self.client.post(
                "/api/v1/shared-subscriptions/spotify/execute",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 999999,
                    "credit_amount_cents": 0,
                },
            )
            self.assertEqual(missing_src.status_code, 404)

            wrong_card_curr = self.client.post(
                "/api/v1/shared-subscriptions/spotify/execute",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 77,
                    "credit_amount_cents": 0,
                },
            )
            self.assertEqual(wrong_card_curr.status_code, 400)

        # 5. Null Firefly payloads: {"data": null} on search & {"attributes": null} on enrichment
        self.firefly_accounts[62] = {"id": "62", "attributes": None}
        with self._mock_firefly():
            with patch(
                "app.services.shared_subscriptions.firefly_client.search_transactions",
                new=AsyncMock(return_value={"data": None}),
            ):
                prev_null = self.client.post(
                    "/api/v1/shared-subscriptions/icloud/preview",
                    json={
                        "charge_date": "2026-12-16",
                        "charge_time": "10:00",
                        "billing_month": 1,
                        "billing_year": 2027,
                        "fallback_asset_account_id": 1,
                        "credit_amount_cents": 0,
                    },
                )
                self.assertEqual(prev_null.status_code, 200)
                self.assertEqual(prev_null.json()["duplicate_matches"], [])

            enriched_null = self.client.get("/api/v1/shared-subscriptions/icloud")
            self.assertEqual(enriched_null.status_code, 200)
            self.assertIsNone(enriched_null.json()["credit_asset_account_name"])
            self.assertIsNone(enriched_null.json()["live_credit_balance_cents"])

        # 6. Duplicate search error: warning in preview vs 502 in execute
        with self._mock_firefly():
            with patch(
                "app.services.shared_subscriptions.firefly_client.search_transactions",
                new=AsyncMock(side_effect=httpx2.ConnectError("search down")),
            ):
                prev_warn = self.client.post(
                    "/api/v1/shared-subscriptions/spotify/preview",
                    json={
                        "charge_date": "2026-12-16",
                        "charge_time": "10:00",
                        "billing_month": 12,
                        "billing_year": 2026,
                        "fallback_asset_account_id": 1,
                        "credit_amount_cents": 0,
                    },
                )
                self.assertEqual(prev_warn.status_code, 200)
                self.assertEqual(
                    [w["code"] for w in prev_warn.json()["warnings"]],
                    ["duplicate_check_unavailable"],
                )

                exec_fail = self.client.post(
                    "/api/v1/shared-subscriptions/spotify/execute",
                    json={
                        "charge_date": "2026-12-16",
                        "charge_time": "10:00",
                        "billing_month": 12,
                        "billing_year": 2026,
                        "fallback_asset_account_id": 1,
                        "credit_amount_cents": 0,
                        "allow_duplicate": False,
                    },
                )
                self.assertEqual(exec_fail.status_code, 502)

        # Restore valid asset account 62 before execute partial-failure test
        self.firefly_accounts[62] = {
            "id": "62",
            "attributes": {
                "type": "asset",
                "name": "Apple App Store Balance",
                "current_balance": "1.00",
            },
        }

        # 7. Partial failure when TX1 succeeded with {"data": null} (no id) and TX2 fails -> still warns
        async def partial_fail_no_id(payload):
            if payload["transactions"][0]["source_id"] == "62":
                return {"data": None}
            raise httpx2.ConnectError("card post timeout")

        with self._mock_firefly(create_side_effect=partial_fail_no_id):
            pfail_noid = self.client.post(
                "/api/v1/shared-subscriptions/icloud/execute",
                json={
                    "charge_date": "2027-03-28",
                    "charge_time": "10:15",
                    "billing_month": 4,
                    "billing_year": 2027,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 100,
                },
            )
            self.assertEqual(pfail_noid.status_code, 502)
            self.assertIn("Avoid re-posting the credit transaction", pfail_noid.json()["detail"])

    def test_max_6_participants_cap_for_spotify_and_icloud(self):
        with Session(self.engine) as session:
            sofia = Person(display_name="Sofia", normalized_name="sofia")
            session.add(sofia)
            session.flush()
            session.add(
                PersonAccountLink(
                    firefly_account_id=6291699,
                    person_id=sofia.id,
                    account_type=PersonAccountType.LIABILITY,
                    currency_code="EUR",
                )
            )
            session.commit()
            sofia_id = sofia.id

        self.firefly_accounts[6291699] = {
            "id": "6291699",
            "attributes": {"type": "liabilities", "name": "IOU Sofia"},
        }
        five_member_ids = [
            self.people_ids["Martina Puccio"],
            self.people_ids["Riccardo"],
            self.people_ids["Davide Lauricella"],
            self.people_ids["Enrico Casella"],
            self.people_ids["Marco"],
        ]
        six_member_ids = five_member_ids + [sofia_id]

        with self._mock_firefly():
            # 1) GET returns max_participants == 6 for both built-in slots
            list_res = self.client.get("/api/v1/shared-subscriptions")
            self.assertEqual(list_res.status_code, 200)
            self.assertEqual(
                {s["slug"]: s["max_participants"] for s in list_res.json()},
                {"spotify": 6, "icloud": 6},
            )

            # 2) Saving 5 members (You + 5 = 6, even with weight=2) succeeds for spotify and icloud
            for slug, exp_id in (("spotify", 53), ("icloud", 64)):
                ok_put = self.client.put(
                    f"/api/v1/shared-subscriptions/{slug}",
                    json={
                        "currency_code": "EUR",
                        "total_amount_cents": 2099 if slug == "spotify" else 999,
                        "self_weight": 1,
                        "personal_expense_account_id": exp_id,
                        "members": [
                            {"person_id": pid, "weight": 2 if idx == 1 else 1}
                            for idx, pid in enumerate(five_member_ids)
                        ],
                    },
                )
                self.assertEqual(ok_put.status_code, 200, ok_put.text)
                self.assertEqual(len(ok_put.json()["members"]), 5)
                self.assertEqual(ok_put.json()["max_participants"], 6)

            # 3) Saving 6 members (You + 6 = 7) rejected with 400 for both spotify and icloud
            for slug, exp_id in (("spotify", 53), ("icloud", 64)):
                too_many_put = self.client.put(
                    f"/api/v1/shared-subscriptions/{slug}",
                    json={
                        "currency_code": "EUR",
                        "total_amount_cents": 2099 if slug == "spotify" else 999,
                        "self_weight": 1,
                        "personal_expense_account_id": exp_id,
                        "members": [{"person_id": pid, "weight": 1} for pid in six_member_ids],
                    },
                )
                self.assertEqual(too_many_put.status_code, 400, too_many_put.text)
                self.assertIn("at most 6 participants", too_many_put.json()["detail"])

            # 4) Preview with 6 active member overrides + self_weight=1 (7 active people) -> 400
            too_many_preview = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 0,
                    "member_overrides": [
                        {"person_id": pid, "weight": 1} for pid in six_member_ids
                    ],
                },
            )
            self.assertEqual(too_many_preview.status_code, 400, too_many_preview.text)
            self.assertIn("at most 6 active participants", too_many_preview.json()["detail"])

            # Skipping self (override_self_weight=0) leaves 6 active people -> 200
            skip_self_preview = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 0,
                    "override_self_weight": 0,
                    "member_overrides": [
                        {"person_id": pid, "weight": 1} for pid in six_member_ids
                    ],
                },
            )
            self.assertEqual(skip_self_preview.status_code, 200, skip_self_preview.text)
            self.assertEqual(len(skip_self_preview.json()["shares"]), 6)

            # Skipping one member override (weight=0) with self_weight=1 leaves 6 active people -> 200
            skip_member_preview = self.client.post(
                "/api/v1/shared-subscriptions/spotify/preview",
                json={
                    "charge_date": "2026-12-16",
                    "charge_time": "10:00",
                    "billing_month": 12,
                    "billing_year": 2026,
                    "fallback_asset_account_id": 1,
                    "credit_amount_cents": 0,
                    "member_overrides": [
                        {"person_id": pid, "weight": 0 if idx == 0 else 1}
                        for idx, pid in enumerate(six_member_ids)
                    ],
                },
            )
            self.assertEqual(skip_member_preview.status_code, 200, skip_member_preview.text)
            self.assertEqual(len(skip_member_preview.json()["shares"]), 6)


if __name__ == "__main__":
    unittest.main()

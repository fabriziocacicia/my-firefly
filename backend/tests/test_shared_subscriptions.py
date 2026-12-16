import unittest
from datetime import date
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import configure_sqlite_pragmas
from app.models.person import Person, PersonAccountLink, PersonAccountType
from app.models.shared_subscription import SharedSubscription, SharedSubscriptionMember
from app.services.shared_subscriptions import (
    ParticipantShare,
    compute_weighted_cents_shares,
    ensure_builtin_subscriptions,
    format_subscription_title,
    plan_mixed_payment,
    save_subscription_config,
    suggest_billing_month,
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

    def test_italian_month_suggestion_and_title_formatting(self):
        self.assertEqual(suggest_billing_month(date(2026, 12, 2), 0), (12, 2026))
        self.assertEqual(suggest_billing_month(date(2026, 12, 30), 1), (1, 2027))
        self.assertEqual(suggest_billing_month(date(2026, 1, 31), 1), (2, 2026))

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
            new=AsyncMock(side_effect=httpx.ConnectError("offline")),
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


if __name__ == "__main__":
    unittest.main()

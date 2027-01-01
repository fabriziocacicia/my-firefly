import unittest
from datetime import date

import httpx2
from app.services.firefly import FireflyClient


class FireflyServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_expense_accounts_calls_search_endpoint(self):
        called = {}

        def handler(request: httpx2.Request) -> httpx2.Response:
            called["url"] = str(request.url)
            called["params"] = dict(request.url.params)
            return httpx2.Response(
                200,
                json={
                    "data": [
                        {"id": "10", "attributes": {"name": "Lidl North"}},
                        {"id": "11", "attributes": {"name": "Lidl South"}},
                    ]
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            results = await client.search_expense_accounts(query="Lidl", limit=10)
            self.assertEqual(len(results), 2)
            self.assertEqual(results[0]["id"], "10")
            self.assertEqual(called["params"]["query"], "Lidl")
            self.assertEqual(called["params"]["type"], "expense")
            self.assertEqual(called["params"]["field"], "name")
            self.assertEqual(called["params"]["limit"], "10")
        finally:
            await client.aclose()

    async def test_get_expense_account_found_and_not_found(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if "/api/v1/accounts/15" in str(request.url):
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "15",
                            "attributes": {
                                "name": "Conad",
                                "active": True,
                                "type": "expense",
                            },
                        }
                    },
                )
            return httpx2.Response(404, json={"message": "Not found"})

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            account = await client.get_expense_account(15)
            self.assertIsNotNone(account)
            self.assertEqual(account["attributes"]["name"], "Conad")

            missing = await client.get_expense_account(999)
            self.assertIsNone(missing)
        finally:
            await client.aclose()

    async def test_get_expense_account_rejects_non_expense_type(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if "/api/v1/accounts/99" in str(request.url):
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "99",
                            "attributes": {
                                "name": "Checking Account",
                                "active": True,
                                "type": "asset",
                            },
                        }
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            non_expense = await client.get_expense_account(99)
            self.assertIsNone(non_expense)
        finally:
            await client.aclose()

    async def test_resolve_expense_account_names_caching(self):
        call_count = 0

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal call_count
            call_count += 1
            if "/api/v1/accounts/20" in str(request.url):
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "20",
                            "attributes": {
                                "name": "Coop",
                                "type": "expense",
                            },
                        }
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            names1 = await client.resolve_expense_account_names({20})
            self.assertEqual(names1, {20: "Coop"})
            self.assertEqual(call_count, 1)

            # Cached: no second HTTP call
            names2 = await client.resolve_expense_account_names({20})
            self.assertEqual(names2, {20: "Coop"})
            self.assertEqual(call_count, 1)
        finally:
            await client.aclose()

    async def test_resolve_expense_account_names_transient_error_not_cached(self):
        attempts = 0

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise httpx2.ConnectError("Network dropped")
            return httpx2.Response(
                200,
                json={
                    "data": {
                        "id": "30",
                        "attributes": {"name": "Lidl", "type": "expense"},
                    }
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            # First attempt fails with network error: returns fallback but does not cache
            names1 = await client.resolve_expense_account_names({30})
            self.assertEqual(names1, {30: "Account #30"})
            self.assertNotIn(30, client._name_cache)

            # Second attempt succeeds and resolves properly
            names2 = await client.resolve_expense_account_names({30})
            self.assertEqual(names2, {30: "Lidl"})
            self.assertIn(30, client._name_cache)
        finally:
            await client.aclose()

    async def test_resolve_expense_account_names_deleted_fallback(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(404, json={"message": "Not found"})

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            names = await client.resolve_expense_account_names({88})
            self.assertEqual(names, {88: "Deleted Firefly Account #88"})
        finally:
            await client.aclose()

    async def test_resolve_expense_account_names_sweep_for_large_sets(self):
        sweep_called = False

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal sweep_called
            if "/api/v1/accounts" in str(request.url) and "type=expense" in str(request.url):
                sweep_called = True
                return httpx2.Response(
                    200,
                    json={
                        "data": [
                            {"id": str(i), "attributes": {"name": f"Store {i}"}}
                            for i in range(1, 10)
                        ],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            requested_ids = {1, 2, 3, 4, 5, 6, 7}
            resolved = await client.resolve_expense_account_names(requested_ids)

            self.assertEqual(len(resolved), 7)
            self.assertEqual(resolved[1], "Store 1")
            self.assertEqual(resolved[7], "Store 7")
            self.assertTrue(sweep_called)
        finally:
            await client.aclose()

    async def test_get_all_revenue_accounts_and_account_by_type(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if "/api/v1/accounts?" in str(request.url) and "type=revenue" in str(request.url):
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "40", "attributes": {"name": "Employer Corp", "type": "revenue"}}],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            if "/api/v1/accounts/40" in str(request.url):
                return httpx2.Response(
                    200,
                    json={"data": {"id": "40", "attributes": {"name": "Employer Corp", "type": "revenue", "active": True}}},
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            revenues = await client.get_all_revenue_accounts()
            self.assertEqual(len(revenues), 1)
            self.assertEqual(revenues[0]["attributes"]["name"], "Employer Corp")

            rev = await client.get_account_by_id(40, expected_type="revenue")
            self.assertIsNotNone(rev)
            wrong_type = await client.get_account_by_id(40, expected_type="asset")
            self.assertIsNone(wrong_type)
        finally:
            await client.aclose()

    async def test_get_all_liability_accounts_fetches_every_page(self):
        requests = []

        def handler(request: httpx2.Request) -> httpx2.Response:
            requests.append(dict(request.url.params))
            page = request.url.params["page"]
            account_id = "90" if page == "1" else "91"
            return httpx2.Response(
                200,
                json={
                    "data": [
                        {
                            "id": account_id,
                            "attributes": {"name": f"Refund {account_id}", "type": "liabilities"},
                        }
                    ],
                    "meta": {"pagination": {"total_pages": 2}},
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            accounts = await client.get_all_liability_accounts()

            self.assertEqual([account["id"] for account in accounts], ["90", "91"])
            self.assertEqual(
                [(request["type"], request["page"], request["limit"]) for request in requests],
                [("liabilities", "1", "100"), ("liabilities", "2", "100")],
            )
        finally:
            await client.aclose()

    async def test_get_all_transactions_for_account_includes_all_types_and_pages(self):
        requests = []

        def handler(request: httpx2.Request) -> httpx2.Response:
            requests.append((request.url.path, dict(request.url.params)))
            page = request.url.params["page"]
            journal_id = "901" if page == "1" else "902"
            return httpx2.Response(
                200,
                json={
                    "data": [
                        {
                            "id": page,
                            "attributes": {
                                "transactions": [
                                    {
                                        "transaction_journal_id": journal_id,
                                        "source_id": "10",
                                        "destination_id": "90",
                                        "type": "withdrawal",
                                    }
                                ]
                            },
                        }
                    ],
                    "meta": {"pagination": {"total_pages": 2}},
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            transactions = await client.get_all_transactions_for_account(90)

            self.assertEqual(
                [
                    (
                        transaction["id"],
                        split["transaction_journal_id"],
                        split["source_id"],
                        split["destination_id"],
                        split["type"],
                    )
                    for transaction in transactions
                    for split in transaction["attributes"]["transactions"]
                ],
                [
                    ("1", "901", "10", "90", "withdrawal"),
                    ("2", "902", "10", "90", "withdrawal"),
                ],
            )
            self.assertEqual(
                requests,
                [
                    (
                        "/api/v1/accounts/90/transactions",
                        {"type": "all", "page": "1", "limit": "100"},
                    ),
                    (
                        "/api/v1/accounts/90/transactions",
                        {"type": "all", "page": "2", "limit": "100"},
                    ),
                ],
            )
        finally:
            await client.aclose()

    async def test_get_all_complete_transactions_for_account_fetches_full_groups_once(self):
        requests = []

        def handler(request: httpx2.Request) -> httpx2.Response:
            requests.append(request.url.path)
            if request.url.path == "/api/v1/accounts/90/transactions":
                return httpx2.Response(
                    200,
                    json={
                        "data": [
                            {
                                "id": "55",
                                "attributes": {
                                    "transactions": [
                                        {"transaction_journal_id": "551", "destination_id": "90"}
                                    ]
                                },
                            },
                            {
                                "id": "55",
                                "attributes": {
                                    "transactions": [
                                        {"transaction_journal_id": "552", "destination_id": "90"}
                                    ]
                                },
                            },
                        ],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            if request.url.path == "/api/v1/transactions/55":
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "55",
                            "attributes": {
                                "transactions": [
                                    {"transaction_journal_id": "551", "destination_id": "90"},
                                    {"transaction_journal_id": "552", "destination_id": "90"},
                                    {"transaction_journal_id": "553", "destination_id": "20"},
                                ]
                            },
                        }
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            transactions = await client.get_all_complete_transactions_for_account(90)

            self.assertEqual(len(transactions), 1)
            self.assertEqual(
                [
                    split["transaction_journal_id"]
                    for split in transactions[0]["attributes"]["transactions"]
                ],
                ["551", "552", "553"],
            )
            self.assertEqual(
                requests,
                ["/api/v1/accounts/90/transactions", "/api/v1/transactions/55"],
            )
        finally:
            await client.aclose()

    async def test_get_all_complete_transactions_for_account_fails_if_group_is_missing(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if request.url.path == "/api/v1/accounts/90/transactions":
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "55", "attributes": {"transactions": []}}],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            return httpx2.Response(404, json={"message": "Not found"})

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            with self.assertRaisesRegex(RuntimeError, "transaction group 55 was not found"):
                await client.get_all_complete_transactions_for_account(90)
        finally:
            await client.aclose()

    async def test_get_all_complete_transactions_for_account_rejects_incomplete_group(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if request.url.path == "/api/v1/accounts/90/transactions":
                transactions = [
                    {"transaction_journal_id": "551"},
                    {"transaction_journal_id": "552"},
                ]
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "55", "attributes": {"transactions": transactions}}],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            return httpx2.Response(
                200,
                json={
                    "data": {
                        "id": "55",
                        "attributes": {"transactions": [{"transaction_journal_id": "551"}]},
                    }
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            with self.assertRaisesRegex(
                RuntimeError, "transaction group 55 is missing account history rows"
            ):
                await client.get_all_complete_transactions_for_account(90)
        finally:
            await client.aclose()

    async def test_get_all_transactions_updated_after_uses_search_and_keeps_split_ids(self):
        requests = []

        def handler(request: httpx2.Request) -> httpx2.Response:
            requests.append((request.url.path, dict(request.url.params)))
            page = request.url.params["page"]
            journal_id = "901" if page == "1" else "902"
            return httpx2.Response(
                200,
                json={
                    "data": [
                        {
                            "id": str(int(page) + 100),
                            "attributes": {
                                "transactions": [
                                    {
                                        "transaction_journal_id": journal_id,
                                        "source_id": "10",
                                        "destination_id": "90",
                                        "type": "withdrawal",
                                    }
                                ]
                            },
                        }
                    ],
                    "meta": {"pagination": {"total_pages": 2}},
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            transactions = await client.get_all_transactions_updated_after(
                date(2026, 11, 30)
            )

            self.assertEqual(
                [transaction["id"] for transaction in transactions], ["101", "102"]
            )
            self.assertEqual(
                [
                    transaction["attributes"]["transactions"][0]
                    for transaction in transactions
                ],
                [
                    {
                        "transaction_journal_id": "901",
                        "source_id": "10",
                        "destination_id": "90",
                        "type": "withdrawal",
                    },
                    {
                        "transaction_journal_id": "902",
                        "source_id": "10",
                        "destination_id": "90",
                        "type": "withdrawal",
                    },
                ],
            )
            self.assertEqual(
                requests,
                [
                    (
                        "/api/v1/search/transactions",
                        {
                            "query": "updated_at_after:2026-11-30",
                            "page": "1",
                            "limit": "100",
                        },
                    ),
                    (
                        "/api/v1/search/transactions",
                        {
                            "query": "updated_at_after:2026-11-30",
                            "page": "2",
                            "limit": "100",
                        },
                    ),
                ],
            )
        finally:
            await client.aclose()

    async def test_new_paginated_reads_return_empty_collections(self):
        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(
                transport=httpx2.MockTransport(
                    lambda request: httpx2.Response(
                        200,
                        json={
                            "data": [],
                            "meta": {"pagination": {"total_pages": 1}},
                        },
                    )
                )
            ),
        )
        try:
            self.assertEqual(await client.get_all_liability_accounts(), [])
            self.assertEqual(await client.get_all_transactions_for_account(90), [])
            self.assertEqual(
                await client.get_all_transactions_updated_after(date(2026, 11, 30)),
                [],
            )
        finally:
            await client.aclose()

    async def test_new_paginated_reads_raise_instead_of_returning_partial_data(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            return httpx2.Response(
                200,
                json={
                    "data": [{"id": "first-page"}],
                    "meta": {"pagination": {"total_pages": 2}},
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            with self.assertRaisesRegex(RuntimeError, "exceeds maximum"):
                await client.get_all_liability_accounts(max_pages=1)
            with self.assertRaisesRegex(RuntimeError, "exceeds maximum"):
                await client.get_all_transactions_for_account(90, max_pages=1)
            with self.assertRaisesRegex(RuntimeError, "exceeds maximum"):
                await client.get_all_transactions_updated_after(
                    date(2026, 11, 30), max_pages=1
                )
        finally:
            await client.aclose()

    async def test_paginated_reads_raise_on_empty_page_before_end(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            page = request.url.params["page"]
            return httpx2.Response(
                200,
                json={
                    "data": [{"id": "first-page"}] if page == "1" else [],
                    "meta": {"pagination": {"total_pages": 2}},
                },
            )

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            with self.assertRaisesRegex(RuntimeError, "empty page 2 of 2"):
                await client.get_all_liability_accounts()
        finally:
            await client.aclose()

    async def test_withdrawal_baseline_rejects_short_final_page_even_if_nonempty(self):
        body = {"data": [{"id": "1", "attributes": {"transactions": [
            {"transaction_journal_id": "11"}, {"transaction_journal_id": "12"},
        ]}}], "meta": {"pagination": {"total_pages": 1, "total": 3}}}
        async with httpx2.AsyncClient(transport=httpx2.MockTransport(
            lambda req: httpx2.Response(200, json=body)
        )) as transport:
            client = FireflyClient(base_url="http://firefly.test", token="test", client=transport)
            with self.assertRaisesRegex(RuntimeError, "journal count"):
                await client.get_all_transactions()
            body["meta"]["pagination"]["total"] = 2
            self.assertEqual(await client.get_all_transactions(), body["data"])

    async def test_paginated_reads_propagate_http_errors(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            if request.url.params["page"] == "1":
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "first-page"}],
                        "meta": {"pagination": {"total_pages": 2}},
                    },
                )
            return httpx2.Response(503, json={"message": "Firefly unavailable"})

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            with self.assertRaises(httpx2.HTTPStatusError):
                await client.get_all_transactions_updated_after(date(2026, 11, 30))
        finally:
            await client.aclose()

    async def test_create_voucher_recharge_deposit_uses_naive_timestamp(self):
        import json as json_mod
        from datetime import date, time

        captured = {}

        def handler(request: httpx2.Request) -> httpx2.Response:
            captured["url"] = str(request.url)
            captured["body"] = json_mod.loads(request.content.decode("utf-8"))
            return httpx2.Response(200, json={"data": {"id": "777"}})

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            resp = await client.create_voucher_recharge_deposit(
                voucher_account_id=10,
                revenue_account_id=40,
                amount=103.20,
                recharge_date=date(2026, 11, 25),
                recharge_time=time(9, 30, 0),
                description="Monthly Buoni Pasto",
                notes="20 vouchers",
            )
            self.assertEqual(resp["data"]["id"], "777")
            tx = captured["body"]["transactions"][0]
            self.assertEqual(tx["type"], "deposit")
            self.assertEqual(tx["date"], "2026-11-25T09:30:00")
            self.assertEqual(tx["amount"], "103.20")
            self.assertEqual(tx["source_id"], "40")
            self.assertEqual(tx["destination_id"], "10")
            self.assertEqual(tx["description"], "Monthly Buoni Pasto")
            self.assertEqual(tx["category_name"], "Income: Benefits")
            self.assertEqual(tx["tags"], ["Meal Voucher"])
        finally:
            await client.aclose()

    async def test_get_all_categories_and_tags_paginated_and_create_tag(self):
        import json as json_mod

        captured = {}

        def handler(request: httpx2.Request) -> httpx2.Response:
            url = str(request.url)
            if "/api/v1/categories" in url:
                page = request.url.params.get("page", "1")
                if page == "1":
                    return httpx2.Response(
                        200,
                        json={
                            "data": [{"id": "1", "attributes": {"name": "Groceries"}}],
                            "meta": {"pagination": {"total_pages": 2}},
                        },
                    )
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "2", "attributes": {"name": "Utilities"}}],
                        "meta": {"pagination": {"total_pages": 2}},
                    },
                )
            if request.method == "GET" and "/api/v1/tags" in url:
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "11", "attributes": {"tag": "Mele"}}],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            if request.method == "POST" and "/api/v1/tags" in url:
                captured["tag_body"] = json_mod.loads(request.content.decode("utf-8"))
                return httpx2.Response(
                    200,
                    json={"data": {"id": "12", "attributes": {"tag": "Bio"}}},
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            cats = await client.get_all_categories()
            self.assertEqual([c["attributes"]["name"] for c in cats], ["Groceries", "Utilities"])

            tags = await client.get_all_tags()
            self.assertEqual([t["attributes"]["tag"] for t in tags], ["Mele"])

            created = await client.create_tag("Bio")
            self.assertEqual(created["data"]["id"], "12")
            self.assertEqual(captured["tag_body"], {"tag": "Bio"})
        finally:
            await client.aclose()

    async def test_get_and_update_transactions(self):
        import json as json_mod

        captured = {}

        def handler(request: httpx2.Request) -> httpx2.Response:
            url = str(request.url)
            if request.method == "GET" and "/api/v1/transactions/55" in url:
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "55",
                            "attributes": {
                                "transactions": [
                                    {"transaction_journal_id": "551", "description": "mele rosse bioo 600g"},
                                    {"transaction_journal_id": "552", "description": "Latte"},
                                ]
                            },
                        }
                    },
                )
            if request.method == "PUT" and "/api/v1/transactions/55" in url:
                captured["put_body"] = json_mod.loads(request.content.decode("utf-8"))
                return httpx2.Response(200, json={"data": {"id": "55"}})
            if request.method == "GET" and "/api/v1/transactions" in url:
                captured["tx_params"] = dict(request.url.params)
                return httpx2.Response(
                    200,
                    json={
                        "data": [{"id": "55", "attributes": {"transactions": []}}],
                        "meta": {"pagination": {"total_pages": 1}},
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            txs = await client.get_all_transactions(tx_type="withdrawal", start="2026-11-01")
            self.assertEqual(len(txs), 1)
            self.assertEqual(captured["tx_params"]["type"], "withdrawal")
            self.assertEqual(captured["tx_params"]["start"], "2026-11-01")

            single = await client.get_transaction_by_id(55)
            self.assertIsNotNone(single)
            self.assertEqual(len(single["attributes"]["transactions"]), 2)

            await client.update_transaction(55, {"apply_rules": False, "transactions": []})
            self.assertEqual(captured["put_body"]["apply_rules"], False)
        finally:
            await client.aclose()

    async def test_get_default_currency_code_normalizes_and_caches(self):
        calls = 0

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal calls
            if request.method == "GET" and "/api/v1/currencies/default" in str(request.url):
                calls += 1
                return httpx2.Response(
                    200,
                    json={"data": {"id": "8", "attributes": {"code": " usd "}}},
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            first = await client.get_default_currency_code()
            second = await client.get_default_currency_code()
            self.assertEqual(first, "USD")
            self.assertEqual(second, "USD")
            self.assertEqual(calls, 1)
        finally:
            await client.aclose()

    async def test_get_default_currency_code_falls_back_to_eur_without_caching_failure(self):
        attempts = 0

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal attempts
            if request.method == "GET" and "/api/v1/currencies/default" in str(request.url):
                attempts += 1
                if attempts == 1:
                    return httpx2.Response(404)
                if attempts == 2:
                    return httpx2.Response(200, json={"data": {"attributes": {"code": "   "}}})
                return httpx2.Response(200, json={"data": {"attributes": {"code": "gbp"}}})
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            self.assertEqual(await client.get_default_currency_code(), "EUR")
            self.assertEqual(await client.get_default_currency_code(), "EUR")
            self.assertEqual(await client.get_default_currency_code(), "GBP")
            self.assertEqual(attempts, 3)
        finally:
            await client.aclose()

    async def test_get_default_currency_code_handles_null_and_non_dict_payloads(self):
        payloads = [
            {"data": None},
            {"data": {"attributes": None}},
            [],
        ]
        idx = 0

        def handler(request: httpx2.Request) -> httpx2.Response:
            nonlocal idx
            body = payloads[idx]
            idx += 1
            return httpx2.Response(200, json=body)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            for _ in payloads:
                self.assertEqual(await client.get_default_currency_code(), "EUR")
        finally:
            await client.aclose()

    async def test_get_all_bills_paginates_and_get_bill_by_id(self):
        def handler(request: httpx2.Request) -> httpx2.Response:
            url = str(request.url)
            if "/api/v1/bills/10" in url:
                return httpx2.Response(
                    200,
                    json={
                        "data": {
                            "id": "10",
                            "attributes": {"name": "Spotify Family", "active": True},
                        }
                    },
                )
            if "/api/v1/bills/999" in url:
                return httpx2.Response(404)
            if "/api/v1/bills" in url:
                page = int(request.url.params.get("page", "1"))
                if page == 1:
                    return httpx2.Response(
                        200,
                        json={
                            "data": [
                                {"id": "10", "attributes": {"name": "Spotify Family", "active": True}},
                            ],
                            "meta": {"pagination": {"total_pages": 2, "current_page": 1}},
                        },
                    )
                return httpx2.Response(
                    200,
                    json={
                        "data": [
                            {"id": "11", "attributes": {"name": "iCloud+ 2TB", "active": True}},
                        ],
                        "meta": {"pagination": {"total_pages": 2, "current_page": 2}},
                    },
                )
            return httpx2.Response(404)

        client = FireflyClient(
            base_url="http://mock-firefly",
            token="mock-token",
            client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)),
        )
        try:
            bills = await client.get_all_bills()
            self.assertEqual([b["id"] for b in bills], ["10", "11"])

            bill = await client.get_bill_by_id(10)
            self.assertIsNotNone(bill)
            self.assertEqual(bill["attributes"]["name"], "Spotify Family")

            self.assertIsNone(await client.get_bill_by_id(999))
        finally:
            await client.aclose()


def test_firefly_status_reads_version_from_flat_about_payload(monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import app
    from app.services.firefly import firefly_client

    payloads = [
        {"data": {"version": "6.4.0", "api_version": "6.4.0", "php_version": "8.4.1", "os": "Linux", "driver": "sqlite"}},
        {"data": {"php_version": "8.4.1"}},
    ]

    async def fake_about():
        return payloads.pop(0)

    monkeypatch.setattr(firefly_client, "get_about", fake_about)
    client = TestClient(app)

    body = client.get("/api/v1/firefly/status").json()
    assert body["connected"] is True
    assert body["version"] == "6.4.0"

    body = client.get("/api/v1/firefly/status").json()
    assert body["connected"] is True
    assert body["version"] is None


if __name__ == "__main__":
    unittest.main()

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import date, time as dt_time
from typing import Optional, Any
import httpx
from app.core.config import settings
from app.core.environment import (
    READ_ONLY_HTTP_METHODS,
    FireflyWriteBlockedError,
    FireflyWriteGuard,
    firefly_write_guard,
)
from app.services.firefly_transaction_utils import index_journals

logger = logging.getLogger(__name__)
MAX_DRY_RUN_PAYLOAD_LOG_CHARS = 4000


def _sanitize_url_for_log(url: httpx.URL) -> str:
    """Return scheme://host[:port]/path without query parameters or credentials."""
    host = url.host or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    port = f":{url.port}" if url.port is not None else ""
    return f"{url.scheme}://{host}{port}{url.path}"


async def _format_dry_run_payload(request: httpx.Request) -> str:
    """Decode and truncate request body for dry-run logging without reading headers."""
    try:
        raw_bytes = request.content
    except httpx.RequestNotRead:
        raw_bytes = await request.aread()

    if not raw_bytes:
        return "<empty>"

    decoded = raw_bytes.decode("utf-8", errors="replace").strip()
    if not decoded:
        return "<empty>"

    try:
        parsed = json.loads(decoded)
        formatted = json.dumps(parsed, ensure_ascii=False, separators=(",", ":"))
    except ValueError:
        formatted = decoded

    if len(formatted) > MAX_DRY_RUN_PAYLOAD_LOG_CHARS:
        return f"{formatted[:MAX_DRY_RUN_PAYLOAD_LOG_CHARS]}… [truncated]"
    return formatted


class FireflyClient:
    def __init__(
        self,
        base_url: Optional[str] = None,
        token: Optional[str] = None,
        client: Optional[httpx.AsyncClient] = None,
        write_guard: Optional[FireflyWriteGuard] = None,
    ):
        self.base_url = (base_url or settings.FIREFLY_URL).rstrip("/")
        self.token = token or settings.FIREFLY_TOKEN
        self._client: Optional[httpx.AsyncClient] = client
        self._write_guard = write_guard or firefly_write_guard
        if self._client is not None:
            self._attach_write_guard(self._client)
        self._name_cache: dict[int, tuple[str, float]] = {}  # account_id -> (name, expires_at)
        self._default_currency_cache: Optional[tuple[str, float]] = None
        self._cache_lock = asyncio.Lock()
        self._cache_ttl: float = 60.0

    @property
    def headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.token}",
            "Accept": "application/vnd.api+json",
            "Content-Type": "application/json",
            "User-Agent": "FireflyCompanion/1.0",
        }

    def _attach_write_guard(self, client: httpx.AsyncClient) -> None:
        event_hooks = getattr(client, "event_hooks", None)
        if not isinstance(event_hooks, dict):
            return
        request_hooks = event_hooks.setdefault("request", [])
        if self._guard_firefly_request not in request_hooks:
            request_hooks.append(self._guard_firefly_request)

    async def _guard_firefly_request(self, request: httpx.Request) -> None:
        method = request.method.upper()
        if method in READ_ONLY_HTTP_METHODS or self._write_guard.is_write_allowed():
            return

        sanitized_url = _sanitize_url_for_log(request.url)
        payload = await _format_dry_run_payload(request)
        logger.info(
            "DEV read-only guard blocked Firefly write: %s %s payload=%s",
            method,
            sanitized_url,
            payload,
        )
        raise FireflyWriteBlockedError(method, request.url.path)

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or getattr(self._client, "is_closed", False):
            self._client = httpx.AsyncClient(
                timeout=15.0,
                event_hooks={"request": [self._guard_firefly_request]},
            )
        return self._client

    async def aclose(self) -> None:
        if self._client and not getattr(self._client, "is_closed", False):
            await self._client.aclose()
            self._client = None

    async def get_about(self) -> dict[str, Any]:
        client = self._get_client()
        resp = await client.get(f"{self.base_url}/api/v1/about", headers=self.headers)
        resp.raise_for_status()
        return resp.json()

    async def get_default_currency_code(self) -> str:
        """Fetch and TTL-cache Firefly III's default currency code, falling back to 'EUR'."""
        now = time.monotonic()
        if self._default_currency_cache and self._default_currency_cache[1] > now:
            return self._default_currency_cache[0]

        async with self._cache_lock:
            now = time.monotonic()
            if self._default_currency_cache and self._default_currency_cache[1] > now:
                return self._default_currency_cache[0]

            try:
                client = self._get_client()
                resp = await client.get(
                    f"{self.base_url}/api/v1/currencies/default",
                    headers=self.headers,
                )
                if resp.status_code == 200:
                    payload = resp.json()
                    data = payload.get("data") if isinstance(payload, dict) else None
                    attrs = data.get("attributes") if isinstance(data, dict) else None
                    raw_code = attrs.get("code") if isinstance(attrs, dict) else None
                    if raw_code and str(raw_code).strip():
                        normalized = str(raw_code).strip().upper()
                        self._default_currency_cache = (normalized, now + self._cache_ttl)
                        return normalized
            except (httpx.HTTPError, ValueError):
                pass
            return "EUR"

    async def get_accounts(
        self, account_type: str = "expense", page: int = 1, limit: int = 50
    ) -> dict[str, Any]:
        client = self._get_client()
        params = {"type": account_type, "page": page, "limit": limit}
        resp = await client.get(
            f"{self.base_url}/api/v1/accounts", headers=self.headers, params=params
        )
        resp.raise_for_status()
        return resp.json()

    async def _get_all_accounts_by_type(
        self, account_type: str, max_pages: int = 100
    ) -> list[dict[str, Any]]:
        """Fetches all accounts of a given type across paginated Firefly III responses."""
        return await self._paginate_collection(
            lambda page: self.get_accounts(
                account_type=account_type, page=page, limit=100
            ),
            max_pages=max_pages,
        )

    async def get_all_expense_accounts(self) -> list[dict[str, Any]]:
        """Fetches all expense accounts across pages."""
        return await self._get_all_accounts_by_type("expense")

    async def get_all_asset_accounts(self) -> list[dict[str, Any]]:
        """Fetches all asset accounts across pages (checking, cash, meal vouchers)."""
        return await self._get_all_accounts_by_type("asset")

    async def get_all_revenue_accounts(self) -> list[dict[str, Any]]:
        """Fetches all revenue accounts across pages (employers, income sources)."""
        return await self._get_all_accounts_by_type("revenue")

    async def get_all_liability_accounts(
        self, max_pages: int = 100
    ) -> list[dict[str, Any]]:
        """Fetches all liability accounts across pages."""
        return await self._get_all_accounts_by_type(
            "liabilities", max_pages=max_pages
        )

    async def search_expense_accounts(
        self, query: str, limit: int = 20
    ) -> list[dict[str, Any]]:
        """
        Searches expense accounts by name via Firefly III GET /api/v1/search/accounts.
        Returns raw list of JSON:API account data objects.
        """
        client = self._get_client()
        params = {"type": "expense", "field": "name", "query": query, "limit": limit}
        resp = await client.get(
            f"{self.base_url}/api/v1/search/accounts",
            headers=self.headers,
            params=params,
        )
        resp.raise_for_status()
        return resp.json().get("data", [])

    async def get_account_by_id(
        self, account_id: int, expected_type: Optional[str] = None
    ) -> Optional[dict[str, Any]]:
        """
        Fetches single account by ID via Firefly III GET /api/v1/accounts/{account_id}.
        If `expected_type` is provided, returns None when the account has a different type.
        """
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/accounts/{account_id}",
            headers=self.headers,
        )
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        data = resp.json().get("data")
        if not data:
            return None
        if expected_type and data.get("attributes", {}).get("type") != expected_type:
            return None
        return data

    async def get_expense_account(self, account_id: int) -> Optional[dict[str, Any]]:
        """
        Fetches single expense account by ID via Firefly III GET /api/v1/accounts/{account_id}.
        Returns account data dict if type is 'expense', or None if 404 or different type.
        """
        return await self.get_account_by_id(account_id, expected_type="expense")

    async def resolve_expense_account_names(
        self, account_ids: set[int]
    ) -> dict[int, str]:
        """
        Resolves expense account IDs to their Firefly account names.
        Backed by a process-local 60-second TTL in-memory cache map.
        Uses asyncio.Lock to serialize cache misses.
        Concurrently fetches up to 5 individual missing accounts; performs a
        paginated sweep across all expense accounts when missing count > 5.
        Fallback to 'Deleted Firefly Account #<id>' on 404.
        """
        if not account_ids:
            return {}

        now = time.monotonic()
        resolved: dict[int, str] = {}
        missing: set[int] = set()

        for aid in account_ids:
            entry = self._name_cache.get(aid)
            if entry and entry[1] > now:
                resolved[aid] = entry[0]
            else:
                missing.add(aid)

        if not missing:
            return resolved

        async with self._cache_lock:
            now = time.monotonic()
            still_missing: set[int] = set()
            for aid in missing:
                entry = self._name_cache.get(aid)
                if entry and entry[1] > now:
                    resolved[aid] = entry[0]
                else:
                    still_missing.add(aid)

            if not still_missing:
                return resolved

            if len(still_missing) <= 5:
                async def _fetch_one(aid: int) -> tuple[int, str]:
                    try:
                        acc = await self.get_expense_account(aid)
                        if acc:
                            name = acc.get("attributes", {}).get("name", f"Account #{aid}")
                        else:
                            name = f"Deleted Firefly Account #{aid}"
                        self._name_cache[aid] = (name, now + self._cache_ttl)
                    except Exception:
                        name = f"Account #{aid}"
                    return aid, name

                results = await asyncio.gather(*(_fetch_one(aid) for aid in still_missing))
                for aid, name in results:
                    resolved[aid] = name
            else:
                try:
                    all_accounts = await self.get_all_expense_accounts()
                    found_in_sweep: set[int] = set()
                    for acc in all_accounts:
                        try:
                            aid = int(acc.get("id"))
                            name = acc.get("attributes", {}).get("name", f"Account #{aid}")
                            self._name_cache[aid] = (name, now + self._cache_ttl)
                            if aid in account_ids:
                                resolved[aid] = name
                                found_in_sweep.add(aid)
                        except (ValueError, TypeError):
                            continue

                    for aid in still_missing - found_in_sweep:
                        name = f"Deleted Firefly Account #{aid}"
                        self._name_cache[aid] = (name, now + self._cache_ttl)
                        resolved[aid] = name
                except Exception:
                    for aid in still_missing:
                        resolved[aid] = f"Account #{aid}"

        return resolved

    async def create_transaction(self, transaction_data: dict[str, Any]) -> dict[str, Any]:
        client = self._get_client()
        resp = await client.post(
            f"{self.base_url}/api/v1/transactions",
            headers=self.headers,
            json=transaction_data,
        )
        resp.raise_for_status()
        return resp.json()

    async def get_transaction_by_id(self, transaction_id: int) -> Optional[dict[str, Any]]:
        """Fetch a transaction group with its splits; return None only on HTTP 404."""
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/transactions/{transaction_id}",
            headers=self.headers,
        )
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        try:
            data = resp.json()
        except ValueError as exc:
            raise RuntimeError(
                f"Firefly returned invalid JSON for transaction group {transaction_id}"
            ) from exc
        if not isinstance(data, dict) or not isinstance(data.get("data"), dict):
            raise RuntimeError(f"Firefly returned an invalid transaction group: {transaction_id}")
        return data["data"]

    async def get_transactions_for_account(
        self, account_id: int, page: int = 1, limit: int = 100
    ) -> dict[str, Any]:
        """Fetches one page of all transaction types associated with an account."""
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/accounts/{account_id}/transactions",
            headers=self.headers,
            params={"type": "all", "page": page, "limit": limit},
        )
        resp.raise_for_status()
        return resp.json()

    async def get_all_transactions_for_account(
        self, account_id: int, max_pages: int = 100
    ) -> list[dict[str, Any]]:
        """Fetches all pages of all transaction types associated with an account."""
        return await self._paginate_collection(
            lambda page: self.get_transactions_for_account(
                account_id=account_id, page=page, limit=100
            ),
            max_pages=max_pages,
            verify_journals=True,
        )

    async def get_all_complete_transactions_for_account(
        self, account_id: int, max_pages: int = 100
    ) -> list[dict[str, Any]]:
        """Fetches each complete transaction group associated with an account."""
        account_transactions = await self.get_all_transactions_for_account(
            account_id=account_id, max_pages=max_pages
        )
        complete_transactions: list[dict[str, Any]] = []
        journal_ids_by_transaction: dict[int, set[int]] = {}

        for account_transaction in account_transactions:
            try:
                transaction_id = int(account_transaction.get("id"))
            except (TypeError, ValueError) as exc:
                raise RuntimeError(
                    "Firefly account history returned a transaction without a valid ID"
                ) from exc
            splits = (account_transaction.get("attributes") or {}).get("transactions")
            if not isinstance(splits, list):
                raise RuntimeError(
                    f"Firefly account history transaction group {transaction_id} has no transaction rows"
                )
            required_journal_ids = journal_ids_by_transaction.setdefault(
                transaction_id, set()
            )
            for split in splits:
                try:
                    required_journal_ids.add(int(split.get("transaction_journal_id")))
                except (TypeError, ValueError) as exc:
                    raise RuntimeError(
                        f"Firefly account history transaction group {transaction_id} "
                        "has a row without a valid journal ID"
                    ) from exc

        for transaction_id, required_journal_ids in journal_ids_by_transaction.items():
            complete_transactions.append(await self.get_complete_transaction(transaction_id, required_journal_ids))

        return complete_transactions

    async def get_complete_transaction(self, group_id: int, required_journals: set[int]) -> dict[str, Any]:
        group = await self.get_transaction_by_id(group_id)
        if group is None:
            raise RuntimeError(f"Firefly transaction group {group_id} was not found")
        if str(group.get("id")) != str(group_id) or not required_journals.issubset(index_journals([group])):
            raise RuntimeError(f"Firefly transaction group {group_id} is missing account history rows")
        return group

    async def update_transaction(
        self, transaction_id: int, transaction_data: dict[str, Any]
    ) -> dict[str, Any]:
        """Updates a Firefly III transaction group via PUT /api/v1/transactions/{id}."""
        client = self._get_client()
        resp = await client.put(
            f"{self.base_url}/api/v1/transactions/{transaction_id}",
            headers=self.headers,
            json=transaction_data,
        )
        resp.raise_for_status()
        return resp.json()

    async def get_transactions(
        self,
        tx_type: str = "withdrawal",
        start: Optional[str] = None,
        end: Optional[str] = None,
        page: int = 1,
        limit: int = 100,
    ) -> dict[str, Any]:
        """Fetches a single page of Firefly III transactions."""
        client = self._get_client()
        params: dict[str, Any] = {"type": tx_type, "page": page, "limit": limit}
        if start:
            params["start"] = start
        if end:
            params["end"] = end
        resp = await client.get(
            f"{self.base_url}/api/v1/transactions",
            headers=self.headers,
            params=params,
        )
        resp.raise_for_status()
        return resp.json()

    async def search_transactions(
        self, query: str, page: int = 1, limit: int = 100
    ) -> dict[str, Any]:
        """Fetches one page from Firefly III's transaction search endpoint."""
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/search/transactions",
            headers=self.headers,
            params={"query": query, "page": page, "limit": limit},
        )
        resp.raise_for_status()
        return resp.json()

    async def get_transactions_updated_after(
        self, updated_after: date, page: int = 1, limit: int = 100
    ) -> dict[str, Any]:
        """Fetches one page of transactions last modified after the given date."""
        return await self.search_transactions(
            query=f"updated_at_after:{updated_after.isoformat()}",
            page=page,
            limit=limit,
        )

    async def get_all_transactions_updated_after(
        self, updated_after: date, max_pages: int = 200
    ) -> list[dict[str, Any]]:
        """Fetches every page of transactions last modified after the given date."""
        return await self._paginate_collection(
            lambda page: self.get_transactions_updated_after(
                updated_after=updated_after, page=page, limit=100
            ),
            max_pages=max_pages,
            verify_journals=True,
        )

    async def _paginate_collection(
        self,
        fetch_page: Callable[[int], Awaitable[dict[str, Any]]],
        max_pages: int = 200,
        *,
        verify_journals: bool = False,
    ) -> list[dict[str, Any]]:
        """Collects paginated JSON:API items across Firefly III endpoints."""
        if max_pages < 1:
            raise ValueError("max_pages must be at least 1")

        collected: list[dict[str, Any]] = []
        page = 1
        expected_pages = expected_total = None
        while page <= max_pages:
            data = await fetch_page(page)
            if not isinstance(data, dict):
                raise RuntimeError(f"Invalid Firefly collection on page {page}")
            items = data.get("data", [])
            meta = data.get("meta")
            pagination = meta.get("pagination", {}) if isinstance(meta, dict) else {}
            if verify_journals:
                if not isinstance(data.get("data"), list) or not isinstance(pagination, dict):
                    raise RuntimeError(f"Invalid Firefly transaction page {page}")
                pages = pagination.get("total_pages")
                if (
                    not isinstance(pages, int) or pages < 1
                    or pagination.get("current_page", page) != page
                    or (expected_pages is not None and pages != expected_pages)
                ):
                    raise RuntimeError(f"Inconsistent Firefly pagination on page {page}")
                expected_pages = pages
                total = pagination.get("total")
                if page > 1 and total != expected_total:
                    raise RuntimeError("Firefly journal total changed during pagination")
                expected_total = total
            total_pages = int(pagination.get("total_pages") or 1)
            if total_pages > max_pages:
                raise RuntimeError(
                    f"Firefly pagination reports {total_pages} pages, "
                    f"which exceeds maximum of {max_pages}"
                )
            if not items:
                if page < total_pages or collected:
                    raise RuntimeError(
                        f"Firefly returned an empty page {page} of {total_pages}"
                    )
                break
            collected.extend(items)
            if page >= total_pages:
                break
            page += 1
        if expected_total is not None and len(index_journals(collected)) != expected_total:
            raise RuntimeError("Firefly journal count does not match the advertised total")
        return collected

    async def get_all_transactions(
        self,
        tx_type: str = "withdrawal",
        start: Optional[str] = None,
        end: Optional[str] = None,
        max_pages: int = 200,
    ) -> list[dict[str, Any]]:
        """Fetches all paginated Firefly III transactions matching the optional window."""
        return await self._paginate_collection(
            lambda page: self.get_transactions(
                tx_type=tx_type, start=start, end=end, page=page, limit=100
            ),
            max_pages=max_pages,
            verify_journals=True,
        )

    async def get_categories(self, page: int = 1, limit: int = 100) -> dict[str, Any]:
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/categories",
            headers=self.headers,
            params={"page": page, "limit": limit},
        )
        resp.raise_for_status()
        return resp.json()

    async def get_all_categories(self) -> list[dict[str, Any]]:
        """Fetches all Firefly III categories across paginated responses."""
        return await self._paginate_collection(
            lambda page: self.get_categories(page=page, limit=100),
            max_pages=100,
        )

    async def get_tags(self, page: int = 1, limit: int = 100) -> dict[str, Any]:
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/tags",
            headers=self.headers,
            params={"page": page, "limit": limit},
        )
        resp.raise_for_status()
        return resp.json()

    async def get_all_tags(self) -> list[dict[str, Any]]:
        """Fetches all Firefly III tags across paginated responses."""
        return await self._paginate_collection(
            lambda page: self.get_tags(page=page, limit=100),
            max_pages=100,
        )

    async def get_bills(self, page: int = 1, limit: int = 100) -> dict[str, Any]:
        """Fetches one page of Firefly III bills."""
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/bills",
            headers=self.headers,
            params={"page": page, "limit": limit},
        )
        resp.raise_for_status()
        return resp.json()

    async def get_all_bills(self) -> list[dict[str, Any]]:
        """Fetches all Firefly III bills across paginated responses."""
        return await self._paginate_collection(
            lambda page: self.get_bills(page=page, limit=100),
            max_pages=100,
        )

    async def get_bill_by_id(self, bill_id: int) -> Optional[dict[str, Any]]:
        """Fetches a single Firefly III bill by ID, returning None on HTTP 404."""
        client = self._get_client()
        resp = await client.get(
            f"{self.base_url}/api/v1/bills/{bill_id}",
            headers=self.headers,
        )
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        payload = resp.json()
        data = payload.get("data") if isinstance(payload, dict) else None
        return data if isinstance(data, dict) else None

    async def create_tag(self, tag_name: str) -> dict[str, Any]:
        """Creates a tag in Firefly III via POST /api/v1/tags."""
        client = self._get_client()
        resp = await client.post(
            f"{self.base_url}/api/v1/tags",
            headers=self.headers,
            json={"tag": tag_name},
        )
        resp.raise_for_status()
        return resp.json()

    async def delete_transaction(self, transaction_id: int) -> None:
        client = self._get_client()
        resp = await client.delete(
            f"{self.base_url}/api/v1/transactions/{transaction_id}",
            headers=self.headers,
        )
        resp.raise_for_status()

    async def create_meal_voucher_split_transactions(
        self,
        date_str: str,
        destination_account_id: int,
        destination_account_name: str,
        ticket_account_id: int,
        ticket_amount: float,
        card_account_id: int,
        total_amount: float,
        description: str = "Supermarket Shopping (Ticket + Card Split)",
    ) -> dict[str, Any]:
        """
        Creates two linked transactions in Firefly III:
        1. From Ticket Account (Buoni Pasto) for `ticket_amount`
        2. From Card/Cash Account for `remainder` (total - ticket_amount)
        """
        remainder = round(total_amount - ticket_amount, 2)
        created_transactions = []

        # 1. Ticket transaction
        if ticket_amount > 0:
            tx1_payload = {
                "error_if_duplicate_hash": False,
                "apply_rules": True,
                "transactions": [
                    {
                        "type": "withdrawal",
                        "date": f"{date_str}T12:00:00+00:00",
                        "amount": f"{ticket_amount:.2f}",
                        "description": f"{description} [Voucher Portion]",
                        "source_id": str(ticket_account_id),
                        "destination_id": str(destination_account_id),
                        "notes": "Paid with Meal Vouchers / Buoni Pasto",
                    }
                ],
            }
            tx1 = await self.create_transaction(tx1_payload)
            created_transactions.append(tx1)

        # 2. Card / Cash remainder transaction
        if remainder > 0:
            tx2_payload = {
                "error_if_duplicate_hash": False,
                "apply_rules": True,
                "transactions": [
                    {
                        "type": "withdrawal",
                        "date": f"{date_str}T12:00:00+00:00",
                        "amount": f"{remainder:.2f}",
                        "description": f"{description} [Card Remainder]",
                        "source_id": str(card_account_id),
                        "destination_id": str(destination_account_id),
                        "notes": "Paid with Card/Cash Remainder",
                    }
                ],
            }
            tx2 = await self.create_transaction(tx2_payload)
            created_transactions.append(tx2)

        return {
            "status": "success",
            "ticket_amount": ticket_amount,
            "card_remainder": remainder,
            "total": total_amount,
            "transactions_created": len(created_transactions),
            "details": created_transactions,
        }

    async def create_voucher_recharge_deposit(
        self,
        voucher_account_id: int,
        revenue_account_id: int,
        amount: float,
        recharge_date: date,
        recharge_time: dt_time,
        description: str,
        category_name: str = "Income: Benefits",
        tags: Optional[list[str]] = None,
        notes: Optional[str] = None,
    ) -> dict[str, Any]:
        """
        Creates a Firefly III deposit transaction from an employer revenue account
        to a meal voucher asset account using a naive ISO-8601 timestamp so Firefly
        evaluates it in the server's configured timezone.
        """
        payload = {
            "error_if_duplicate_hash": False,
            "apply_rules": True,
            "transactions": [
                {
                    "type": "deposit",
                    "date": f"{recharge_date.isoformat()}T{recharge_time.strftime('%H:%M:%S')}",
                    "amount": f"{amount:.2f}",
                    "description": description,
                    "source_id": str(revenue_account_id),
                    "destination_id": str(voucher_account_id),
                    "category_name": category_name,
                    "tags": tags if tags is not None else ["Meal Voucher"],
                    "notes": notes or "",
                }
            ],
        }
        return await self.create_transaction(payload)


firefly_client = FireflyClient()

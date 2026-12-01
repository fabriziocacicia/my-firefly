#!/usr/bin/env python3
"""Read-only probe of the Firefly III responses that issue #53 relies on.

Run it where the companion backend runs, for example inside its container:

    docker cp firefly_probe.py firefly_companion_backend:/tmp/firefly_probe.py
    docker exec firefly_companion_backend python /tmp/firefly_probe.py
    docker exec firefly_companion_backend rm /tmp/firefly_probe.py

FIREFLY_URL and FIREFLY_TOKEN come from the environment, or from --env-file.
Only GET requests are sent. The output contains counts, field names, account
types, dates compared with --since and liability IDs. It never contains the
token, descriptions, amounts or notes; account names only with --names.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Any, Callable, Iterable, Optional

EXPECTED_VERSION = "6.7.9"
LIABILITY_SPLIT_TYPES = {"Loan", "Debt", "Mortgage"}
GROUP_FIELDS = ("created_at", "updated_at", "group_title", "transactions")
SPLIT_FIELDS = (
    "transaction_journal_id",
    "type",
    "date",
    "source_id",
    "source_type",
    "destination_id",
    "destination_type",
    "amount",
    "currency_code",
)


class ProbeError(Exception):
    pass


class Report:
    def __init__(self) -> None:
        self.warnings: list[str] = []
        self.group_keys: set[str] = set()
        self.split_keys: set[str] = set()

    @staticmethod
    def section(title: str) -> None:
        print(f"\n== {title} ==")

    @staticmethod
    def ok(message: str) -> None:
        print(f"[OK]   {message}")

    @staticmethod
    def info(message: str) -> None:
        print(f"[INFO] {message}")

    def warn(self, message: str) -> None:
        self.warnings.append(message)
        print(f"[WARN] {message}")


class ReadOnlyFirefly:
    def __init__(
        self, base_url: str, token: str, page_size: int, max_pages: int, group_fetches: int
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.page_size = page_size
        self.max_pages = max_pages
        self.group_fetches_left = group_fetches
        self.requests = 0

    def get(self, path: str, params: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        url = self.base_url + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        request = urllib.request.Request(
            url,
            method="GET",
            headers={
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/vnd.api+json",
            },
        )
        self.requests += 1
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                body = response.read()
        except urllib.error.HTTPError as exc:
            raise ProbeError(f"GET {path} -> HTTP {exc.code}{_error_message(exc)}") from None
        except (urllib.error.URLError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise ProbeError(f"GET {path} -> {reason}") from None
        try:
            payload = json.loads(body)
        except ValueError:
            raise ProbeError(f"GET {path} -> response is not JSON (wrong URL?)") from None
        if not isinstance(payload, dict):
            raise ProbeError(f"GET {path} -> unexpected JSON document")
        return payload

    def collect(self, path: str, params: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """Reads every page; fails instead of returning a partial list."""
        items: list[dict[str, Any]] = []
        page = 1
        while True:
            payload = self.get(path, {**params, "page": page, "limit": self.page_size})
            data = payload.get("data")
            pagination = (payload.get("meta") or {}).get("pagination")
            if not isinstance(data, list):
                raise ProbeError(f"GET {path} page {page}: 'data' is not a list")
            if not isinstance(pagination, dict):
                raise ProbeError(f"GET {path} page {page}: meta.pagination is missing")
            total_pages = int(pagination.get("total_pages") or 1)
            if total_pages > self.max_pages:
                raise ProbeError(
                    f"GET {path}: {total_pages} pages exceed --max-pages {self.max_pages}"
                )
            if not data and page < total_pages:
                raise ProbeError(f"GET {path}: empty page {page} of {total_pages}")
            items.extend(data)
            if not data or page >= total_pages:
                return items, {
                    "pages": page,
                    "total": pagination.get("total"),
                    "per_page": pagination.get("per_page"),
                }
            page += 1

    def total(self, path: str, params: dict[str, Any]) -> Optional[int]:
        payload = self.get(path, {**params, "page": 1, "limit": 1})
        value = ((payload.get("meta") or {}).get("pagination") or {}).get("total")
        return int(value) if value is not None else None


def _error_message(exc: urllib.error.HTTPError) -> str:
    try:
        message = json.loads(exc.read()).get("message")
    except Exception:
        return ""
    return f" ({str(message)[:160]})" if message else ""


def load_settings(env_file: Optional[str]) -> dict[str, str]:
    values: dict[str, str] = {}
    if env_file:
        with open(env_file, encoding="utf-8") as handle:
            for raw in handle:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.removeprefix("export ").split("=", 1)
                values[key.strip()] = value.strip().strip("'\"")
    for key in ("FIREFLY_URL", "FIREFLY_TOKEN"):
        if os.environ.get(key):
            values[key] = os.environ[key]
    return values


def splits_of(group: dict[str, Any]) -> list[dict[str, Any]]:
    splits = (group.get("attributes") or {}).get("transactions")
    return [split for split in splits if isinstance(split, dict)] if isinstance(splits, list) else []


def journal_ids(groups: Iterable[dict[str, Any]]) -> list[str]:
    return [str(split.get("transaction_journal_id")) for group in groups for split in splits_of(group)]


def duplicates(values: Iterable[Any]) -> int:
    return sum(count - 1 for count in Counter(values).values() if count > 1)


def date_part(value: Any) -> Optional[str]:
    return value[:10] if isinstance(value, str) and len(value) >= 10 else None


def utc_offset(value: Any) -> str:
    if not isinstance(value, str) or len(value) < 19:
        return "unparsable"
    suffix = value[19:]
    if suffix.startswith("."):
        suffix = suffix.lstrip(".0123456789")
    return suffix or "none"


def show_counter(report: Report, label: str, counter: Counter) -> None:
    if not counter:
        report.info(f"{label}: none")
        return
    report.info(f"{label}:")
    for key, count in counter.most_common():
        print(f"         {count:>6}  {key}")


def check_shape(report: Report, groups: list[dict[str, Any]]) -> None:
    missing_group: Counter = Counter()
    missing_split: Counter = Counter()
    for group in groups:
        attributes = group.get("attributes") or {}
        report.group_keys.update(attributes)
        missing_group.update(field for field in GROUP_FIELDS if field not in attributes)
        for split in splits_of(group):
            report.split_keys.update(split)
            missing_split.update(field for field in SPLIT_FIELDS if split.get(field) in (None, ""))
    if missing_group or missing_split:
        for field, count in sorted((missing_group + missing_split).items()):
            report.warn(f"field '{field}' missing or empty {count} time(s)")
    elif groups:
        report.ok("every group and split has the fields the companion reads")


def check_pagination(report: Report, items: list[dict[str, Any]], meta: dict[str, Any], requested: int) -> None:
    report.info(f"{len(items)} item(s) in {meta['pages']} page(s); pagination total {meta['total']}")
    if meta["total"] is not None and int(meta["total"]) != len(items):
        report.warn(f"pagination total {meta['total']} differs from {len(items)} items read")
    if meta["per_page"] is not None and int(meta["per_page"]) != requested:
        report.info(f"Firefly used page size {meta['per_page']} instead of {requested}")


def compare_full_groups(
    client: ReadOnlyFirefly,
    report: Report,
    groups: list[dict[str, Any]],
    is_target: Callable[[dict[str, Any]], bool],
) -> None:
    """Re-reads multi-split groups to learn whether the list returned every split."""
    candidates = {
        str(group.get("id")): group
        for group in groups
        if len(splits_of(group)) > 1 or (group.get("attributes") or {}).get("group_title")
    }
    if not candidates:
        report.info("no multi-split group in this result")
        return
    fetched = partial = mixed = failed = 0
    for group_id, group in candidates.items():
        if client.group_fetches_left <= 0:
            break
        client.group_fetches_left -= 1
        try:
            full = client.get(f"/api/v1/transactions/{group_id}").get("data") or {}
        except ProbeError:
            failed += 1
            continue
        fetched += 1
        full_splits = splits_of(full)
        returned = set(journal_ids([group]))
        if returned < set(journal_ids([full])):
            partial += 1
        if any(is_target(split) for split in full_splits) and any(
            split.get("destination_type") == "Expense account" and not is_target(split)
            for split in full_splits
        ):
            mixed += 1
    report.info(
        f"multi-split groups: {len(candidates)}, re-read in full: {fetched}, "
        f"returned with fewer splits than the full group: {partial}, "
        f"with a sibling split still going to an expense account: {mixed}"
    )
    if failed:
        report.warn(f"{failed} full group read(s) failed")
    if fetched < len(candidates) and not failed:
        report.info("--max-group-fetches reached: remaining groups not re-read")


def probe_version(client: ReadOnlyFirefly, report: Report) -> None:
    report.section("Version (GET /api/v1/about)")
    data = client.get("/api/v1/about").get("data") or {}
    version = data.get("version")
    message = f"Firefly III {version} (API {data.get('api_version')})"
    if version == EXPECTED_VERSION:
        report.ok(message)
    else:
        report.warn(f"{message}; the design was checked against {EXPECTED_VERSION}")


def probe_liabilities(client: ReadOnlyFirefly, report: Report, show_names: bool) -> list[dict[str, Any]]:
    report.section("Liability accounts (GET /api/v1/accounts?type=liabilities)")
    accounts, meta = client.collect("/api/v1/accounts", {"type": "liabilities"})
    check_pagination(report, accounts, meta, client.page_size)
    kinds: Counter = Counter()
    for account in accounts:
        attributes = account.get("attributes") or {}
        kinds[
            f"type={attributes.get('type')} liability_type={attributes.get('liability_type')} "
            f"direction={attributes.get('liability_direction')} active={attributes.get('active')}"
        ] += 1
    show_counter(report, "account kinds", kinds)
    if not accounts:
        report.warn("no liability account: the refund account must exist in Firefly")
    for account in accounts:
        name = (account.get("attributes") or {}).get("name") if show_names else None
        report.info(f"liability ID {account.get('id')}" + (f": {name}" if name else ""))
    return accounts


def probe_account_history(client: ReadOnlyFirefly, report: Report, account_id: str) -> None:
    report.section(f"History of liability {account_id} (GET /api/v1/accounts/{account_id}/transactions?type=all)")
    try:
        groups, meta = client.collect(f"/api/v1/accounts/{account_id}/transactions", {"type": "all"})
    except ProbeError as exc:
        report.warn(str(exc))
        return
    check_pagination(report, groups, meta, client.page_size)
    check_shape(report, groups)
    ids = journal_ids(groups)
    report.info(f"{len(ids)} split(s), duplicated journal IDs: {duplicates(ids)}")
    movements: Counter = Counter()
    for group in groups:
        for split in splits_of(group):
            if str(split.get("source_id")) == account_id:
                movements[f"{split.get('type')}: this liability -> {split.get('destination_type')}"] += 1
            elif str(split.get("destination_id")) == account_id:
                movements[f"{split.get('type')}: {split.get('source_type')} -> this liability"] += 1
            else:
                movements[f"{split.get('type')}: {split.get('source_type')} -> {split.get('destination_type')} (not this liability)"] += 1
    show_counter(report, "splits by type and direction", movements)
    compare_full_groups(client, report, groups, lambda split: str(split.get("destination_id")) == account_id)


def probe_modified_search(client: ReadOnlyFirefly, report: Report, since: date) -> None:
    query = f"updated_at_after:{since.isoformat()}"
    report.section(f"Modified transactions (GET /api/v1/search/transactions, query={query})")
    try:
        groups, meta = client.collect("/api/v1/search/transactions", {"query": query})
    except ProbeError as exc:
        report.warn(str(exc))
        return
    check_pagination(report, groups, meta, client.page_size)
    check_shape(report, groups)
    ids = journal_ids(groups)
    report.info(
        f"{len(ids)} split(s); duplicated group IDs: {duplicates(str(g.get('id')) for g in groups)}, "
        f"duplicated journal IDs: {duplicates(ids)}"
    )
    splits = [split for group in groups for split in splits_of(group)]
    show_counter(report, "split types", Counter(str(split.get("type")) for split in splits))
    since_text = since.isoformat()
    older = sum(1 for split in splits if (date_part(split.get("date")) or since_text) < since_text)
    if older:
        report.ok(f"{older} split(s) have a transaction date before {since_text}: the filter is not on the purchase date")
    elif splits:
        report.info(f"no split dated before {since_text}: this sample cannot tell modification date from purchase date")
    else:
        report.info(f"nothing modified since {since_text}: rerun with an older --since")
    relative: Counter = Counter()
    for group in groups:
        updated = date_part((group.get("attributes") or {}).get("updated_at"))
        relative["unknown" if updated is None else "before" if updated < since_text else "same day" if updated == since_text else "after"] += 1
    show_counter(report, f"group updated_at compared with {since_text}", relative)
    offsets = Counter(utc_offset((g.get("attributes") or {}).get("updated_at")) for g in groups)
    show_counter(report, "UTC offsets in group updated_at", offsets)
    touching = sum(
        1
        for split in splits
        if split.get("source_type") in LIABILITY_SPLIT_TYPES or split.get("destination_type") in LIABILITY_SPLIT_TYPES
    )
    report.info(f"splits touching a liability: {touching}")
    compare_full_groups(client, report, groups, lambda split: split.get("destination_type") in LIABILITY_SPLIT_TYPES)


def probe_search_controls(client: ReadOnlyFirefly, report: Report, since: date) -> None:
    report.section("Search controls (limit=1, totals only)")
    future = date.today() + timedelta(days=2)
    try:
        future_total = client.total("/api/v1/search/transactions", {"query": f"updated_at_after:{future.isoformat()}"})
        since_total = client.total("/api/v1/search/transactions", {"query": f"updated_at_after:{since.isoformat()}"})
        all_total = client.total("/api/v1/transactions", {"type": "all"})
    except ProbeError as exc:
        report.warn(str(exc))
        return
    if future_total == 0:
        report.ok(f"updated_at_after:{future.isoformat()} returns 0 groups")
    else:
        report.warn(f"updated_at_after:{future.isoformat()} returns {future_total} groups instead of 0")
    report.info(f"groups modified since {since.isoformat()}: {since_total}; all transaction groups: {all_total}")
    if all_total and since_total is not None and since_total >= all_total:
        report.warn("the modification search returned every transaction: the operator may be ignored")


def parse_args(argv: Optional[list[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", type=date.fromisoformat, default=date.today() - timedelta(days=30),
                        help="modification date for updated_at_after (YYYY-MM-DD, default: 30 days ago)")
    parser.add_argument("--liability-id", action="append", default=[],
                        help="read the history of this liability only (repeatable; default: all)")
    parser.add_argument("--names", action="store_true", help="also print liability names")
    parser.add_argument("--env-file", help="read FIREFLY_URL and FIREFLY_TOKEN from this file")
    parser.add_argument("--page-size", type=int, default=100)
    parser.add_argument("--max-pages", type=int, default=50)
    parser.add_argument("--max-group-fetches", type=int, default=100,
                        help="maximum full re-reads of multi-split groups")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    settings = load_settings(args.env_file)
    if not settings.get("FIREFLY_URL") or not settings.get("FIREFLY_TOKEN"):
        print("FIREFLY_URL and FIREFLY_TOKEN are required (environment or --env-file).", file=sys.stderr)
        return 2
    client = ReadOnlyFirefly(
        settings["FIREFLY_URL"], settings["FIREFLY_TOKEN"], args.page_size, args.max_pages, args.max_group_fetches
    )
    report = Report()
    parts = urllib.parse.urlsplit(client.base_url)
    print("Firefly probe for issue #53 - read-only, GET requests only")
    print(
        f"Firefly: {parts.scheme}://{parts.netloc} | since: {args.since.isoformat()} | "
        f"page size: {args.page_size} | local UTC offset: {datetime.now().astimezone().strftime('%z')}"
    )
    try:
        probe_version(client, report)
        liabilities = probe_liabilities(client, report, args.names)
    except ProbeError as exc:
        print(f"\n[FAIL] {exc}")
        print(f"Requests sent: {client.requests} (GET only)")
        return 2
    known = {str(account.get("id")) for account in liabilities}
    selected = [str(value) for value in args.liability_id] or sorted(known, key=lambda v: (len(v), v))
    for account_id in selected:
        if account_id not in known:
            report.warn(f"ID {account_id} is not among the liability accounts")
            continue
        probe_account_history(client, report, account_id)
    probe_modified_search(client, report, args.since)
    probe_search_controls(client, report, args.since)
    report.section("Field names seen (names only, no values)")
    report.info("group attributes: " + ", ".join(sorted(report.group_keys)))
    report.info("split fields: " + ", ".join(sorted(report.split_keys)))
    report.section("Summary")
    print(f"Warnings: {len(report.warnings)}")
    for warning in report.warnings:
        print(f"  - {warning}")
    print(f"Requests sent: {client.requests} (GET only)")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Read-only suggestions of a store for each unassociated `Refund …` liability."""

import re
from collections import defaultdict
from datetime import date
from typing import Dict, List, Literal, Optional, Protocol, Sequence, Set

from pydantic import BaseModel
from sqlmodel import Session, func, or_, select

from app.models.account_metadata import RefundAccountMapping
from app.models.firefly_cache import FireflySyncedSplit
from app.models.receipt import Receipt, RetiredReceiptPush
from app.services.firefly_backlog import chunked

MAX_CANDIDATES = 3


class RefundProposalCandidate(BaseModel):
    store_account_id: int
    basis: Literal["evidence", "name"]
    evidence_count: int
    latest_evidence_date: Optional[date] = None


class RefundProposal(BaseModel):
    liability_account_id: int
    candidates: List[RefundProposalCandidate]
    more_candidates: int = 0


class FireflyAccount(Protocol):
    id: int
    name: str
    active: bool


class FireflyExpenseAccount(FireflyAccount, Protocol):
    company_name: Optional[str]


class _Evidence:
    def __init__(self) -> None:
        self.groups: Set[int] = set()
        self.latest = date.min

    def add(self, group_id: int, day: date) -> None:
        self.groups.add(group_id)
        self.latest = max(self.latest, day)


def _is_refund_account_name(name: str) -> bool:
    return name.strip().lower().startswith("refund")


def propose_refund_accounts(
    session: Session,
    liabilities: Sequence[FireflyAccount],
    expense_accounts: Sequence[FireflyExpenseAccount],
) -> List[RefundProposal]:
    mappings = session.exec(select(RefundAccountMapping)).all()
    mapped_liabilities = {m.liability_account_id for m in mappings}
    mapped_stores = {m.store_account_id for m in mappings}

    eligible_liabilities = [
        account
        for account in liabilities
        if account.active
        and account.id not in mapped_liabilities
        and _is_refund_account_name(account.name)
    ]
    eligible_stores = {
        account.id: account
        for account in expense_accounts
        if account.active and account.id not in mapped_stores
    }
    evidence = _collect_evidence(
        session,
        {account.id for account in eligible_liabilities},
        {account.id for account in expense_accounts},
    )

    proposals: List[RefundProposal] = []
    needs_name_fallback = any(
        not evidence.get(account.id) for account in eligible_liabilities
    )
    purchase_counts = (
        _cached_purchase_counts(session, set(eligible_stores))
        if needs_name_fallback
        else {}
    )
    for liability in sorted(
        eligible_liabilities, key=lambda a: (a.name.strip().casefold(), a.id)
    ):
        liability_evidence = evidence.get(liability.id, {})
        if liability_evidence:
            ranked = _rank_evidence(liability_evidence, eligible_stores)
        else:
            ranked = _rank_name_matches(
                liability, eligible_stores, purchase_counts
            )
        if ranked:
            proposals.append(
                RefundProposal(
                    liability_account_id=liability.id,
                    candidates=ranked[:MAX_CANDIDATES],
                    more_candidates=max(0, len(ranked) - MAX_CANDIDATES),
                )
            )
    return proposals


def _words(text: str) -> List[str]:
    return re.findall(r"[^\W_]+", text.casefold())


def _cached_purchase_counts(session: Session, store_ids: Set[int]) -> Dict[int, int]:
    if not store_ids:
        return {}
    rows = session.exec(
        select(
            FireflySyncedSplit.firefly_expense_account_id,
            func.count(FireflySyncedSplit.id),
        )
        .where(FireflySyncedSplit.firefly_expense_account_id.in_(store_ids))
        .group_by(FireflySyncedSplit.firefly_expense_account_id)
    ).all()
    return {account_id: count for account_id, count in rows}


def _rank_name_matches(
    liability: FireflyAccount,
    eligible_stores: Dict[int, FireflyExpenseAccount],
    purchase_counts: Dict[int, int],
) -> List[RefundProposalCandidate]:
    target_words = set(_words(liability.name)[1:])
    if not target_words:
        return []

    ranked = []
    for store_id, store in eligible_stores.items():
        store_words = set(_words(store.name))
        chain_words = set(_words(store.company_name or ""))
        if target_words == store_words:
            tier = 0
        elif target_words.issubset(store_words):
            tier = 1
        elif target_words.issubset(store_words | chain_words):
            tier = 2
        else:
            continue
        ranked.append((tier, store_id, store))

    ranked.sort(
        key=lambda item: (
            item[0],
            -purchase_counts.get(item[1], 0),
            item[2].name.casefold(),
            item[1],
        )
    )
    return [
        RefundProposalCandidate(
            store_account_id=store_id,
            basis="name",
            evidence_count=0,
            latest_evidence_date=None,
        )
        for _, store_id, _ in ranked
    ]


def _collect_evidence(
    session: Session, liability_ids: Set[int], expense_account_ids: Set[int]
) -> Dict[int, Dict[int, _Evidence]]:
    """Map each liability to the stores its refund groups point to, eligible or not."""
    if not liability_ids:
        return {}
    retired_groups = select(RetiredReceiptPush.firefly_transaction_id)
    refund_splits = session.exec(
        select(FireflySyncedSplit).where(
            FireflySyncedSplit.firefly_expense_account_id.in_(liability_ids),
            FireflySyncedSplit.firefly_transaction_id.not_in(retired_groups),
        )
    ).all()
    group_ids = sorted({s.firefly_transaction_id for s in refund_splits})

    receipt_store_by_group: Dict[int, int] = {}
    stores_by_group: Dict[int, Set[int]] = defaultdict(set)
    for batch in chunked(group_ids):
        receipts = session.exec(
            select(Receipt).where(
                or_(
                    Receipt.firefly_transaction_id.in_(batch),
                    Receipt.firefly_voucher_transaction_id.in_(batch),
                )
            )
        ).all()
        for receipt in receipts:
            for group_id in (receipt.firefly_transaction_id, receipt.firefly_voucher_transaction_id):
                if group_id is not None:
                    receipt_store_by_group[group_id] = receipt.firefly_account_id
        group_splits = session.exec(
            select(FireflySyncedSplit).where(
                FireflySyncedSplit.firefly_transaction_id.in_(batch)
            )
        ).all()
        for group_split in group_splits:
            # Liability destinations are never expense accounts, so the refund split itself is skipped.
            if group_split.firefly_expense_account_id in expense_account_ids:
                stores_by_group[group_split.firefly_transaction_id].add(
                    group_split.firefly_expense_account_id
                )

    evidence: Dict[int, Dict[int, _Evidence]] = defaultdict(lambda: defaultdict(_Evidence))
    for refund_split in refund_splits:
        group_id = refund_split.firefly_transaction_id
        store_id = receipt_store_by_group.get(group_id)
        if store_id is None:
            group_stores = stores_by_group.get(group_id, set())
            if len(group_stores) != 1:
                continue
            store_id = next(iter(group_stores))
        evidence[refund_split.firefly_expense_account_id][store_id].add(
            group_id, refund_split.tx_date
        )
    return evidence


def _rank_evidence(
    evidence_by_store: Dict[int, _Evidence],
    eligible_stores: Dict[int, FireflyExpenseAccount],
) -> List[RefundProposalCandidate]:
    ranked = sorted(
        (
            (store_id, found)
            for store_id, found in evidence_by_store.items()
            if store_id in eligible_stores
        ),
        key=lambda item: (
            -len(item[1].groups),
            -item[1].latest.toordinal(),
            eligible_stores[item[0]].name.casefold(),
            item[0],
        ),
    )
    return [
        RefundProposalCandidate(
            store_account_id=store_id,
            basis="evidence",
            evidence_count=len(found.groups),
            latest_evidence_date=found.latest,
        )
        for store_id, found in ranked
    ]

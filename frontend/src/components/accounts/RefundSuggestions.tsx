import { useEffect, useId, useState } from 'react';
import { api } from '../../api/client';
import type { FireflyExpenseAccount, FireflyLiabilityAccount, RefundProposal, RefundProposalCandidate } from '../../types';
import { accountLabel } from './AccountCombobox';
import { actionClass, panelClass } from './RefundAccountForm';

const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed';
const formatDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});

function reason({ basis, evidence_count: count, latest_evidence_date: latest }: RefundProposalCandidate) {
  if (basis === 'name' || !latest) return 'Name matches';
  return `${count} returned ${count === 1 ? 'purchase' : 'purchases'} from transactions at this store, latest ${formatDate(latest)}`;
}

interface Props {
  reload: number;
  liabilities: FireflyLiabilityAccount[];
  stores: FireflyExpenseAccount[];
  onConfirm: (liabilityId: number, storeId: number) => void;
}

export function RefundSuggestions({ reload, liabilities, stores, onConfirm }: Props) {
  const [proposals, setProposals] = useState<RefundProposal[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const titleId = useId();

  useEffect(() => {
    let active = true;
    api.refundMappings.proposals()
      .then(result => { if (active) { setProposals(result); setError(''); } })
      .catch(failure => { if (active) setError(message(failure)); });
    return () => { active = false; };
  }, [reload, retry]);

  const liabilityById = new Map(liabilities.map(a => [a.id, a]));
  const storeById = new Map(stores.map(a => [a.id, a]));
  // Until the reload after a write lands, drop pairs the form would no longer offer.
  const visible = proposals
    .filter(p => liabilityById.has(p.liability_account_id))
    .map(p => ({ ...p, candidates: p.candidates.filter(c => storeById.has(c.store_account_id)) }))
    .filter(p => p.candidates.length > 0);
  if (!error && !visible.length) return null;

  return (
    <section aria-labelledby={titleId} className={panelClass}>
      <h3 id={titleId} className="font-semibold text-slate-900">Suggested associations</h3>
      {error ? <div role="alert" className="mt-3 space-y-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
        <p>Could not load suggestions: {error}</p>
        <button type="button" className={actionClass} onClick={() => { setError(''); setRetry(n => n + 1); }}>Retry</button>
      </div> : <>
        <p className="mt-1 text-sm text-slate-600">Based on synced Firefly transactions. Nothing is saved until you confirm.</p>
        <ul className="mt-3 divide-y divide-slate-100">
          {visible.map(({ liability_account_id: id, candidates, more_candidates: more }) => {
            const liabilityLabel = accountLabel(liabilityById.get(id)!);
            return <li key={id} className="py-3 first:pt-0 last:pb-0">
              <p className="break-words text-sm font-semibold text-slate-900">{liabilityLabel}</p>
              <ul aria-label={`Suggested stores for ${liabilityLabel}`} className="mt-2 space-y-2">
                {candidates.map(candidate => {
                  const store = storeById.get(candidate.store_account_id)!;
                  const storeLabel = accountLabel(store);
                  return <li key={store.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
                    <div className="min-w-0 text-sm">
                      <p className="break-words font-medium text-slate-900">{storeLabel}</p>
                      {store.company_name && <p className="text-slate-600">Chain: {store.company_name}</p>}
                      <p className="text-slate-600">{reason(candidate)}</p>
                    </div>
                    <button type="button" className={actionClass} aria-label={`Confirm ${liabilityLabel} with ${storeLabel}`}
                      onClick={() => onConfirm(id, store.id)}>Confirm</button>
                  </li>;
                })}
              </ul>
              {more > 0 && <p className="mt-2 text-sm text-slate-600">
                {more} other {more === 1 ? 'store also matches' : 'stores also match'}. Use New association below to pick a different store.
              </p>}
            </li>;
          })}
        </ul>
      </>}
    </section>
  );
}

import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { FireflyExpenseAccount, FireflyLiabilityAccount, RefundAccountMapping } from '../../types';
import { accountLabel } from './AccountCombobox';
import { actionClass, errorMessage, panelClass, RefundAccountForm } from './RefundAccountForm';
import { RefundSuggestions } from './RefundSuggestions';

type Directory = { liabilities: FireflyLiabilityAccount[]; mappings: RefundAccountMapping[] };
type RowAction = { id: number; kind: 'change' | 'remove' };

export function RefundAccountsTab({
  stores,
  onMappingsChanged,
}: {
  stores: FireflyExpenseAccount[];
  onMappingsChanged?: () => Promise<void> | void;
}) {
  const [data, setData] = useState<Directory | null>(null);
  const [readError, setReadError] = useState('');
  const [writeError, setWriteError] = useState('');
  const [reload, setReload] = useState(0);
  const [writes, setWrites] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<RowAction | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([api.firefly.getLiabilityAccounts(), api.refundMappings.list()])
      .then(([liabilities, mappings]) => { if (active) setData({ liabilities, mappings }); })
      .catch(error => { if (active) setReadError(errorMessage(error)); });
    return () => { active = false; };
  }, [reload]);

  const mutate = async (id: number, request: () => Promise<RefundAccountMapping | void>, success: string) => {
    setBusy(true);
    setNotice('');
    setWriteError('');
    try {
      const saved = await request();
      setData(current => {
        if (!current) return current;
        const mappings = current.mappings.filter(mapping => mapping.liability_account_id !== id);
        if (saved) mappings.push(saved);
        return { ...current, mappings: mappings.sort((a, b) => a.liability_account_id - b.liability_account_id) };
      });
      setAction(null);
      setNotice(success);
      await onMappingsChanged?.();
    } catch (error) {
      setWriteError(errorMessage(error));
      // Creation can commit before its history request fails. Re-read; never replay a write.
      try {
        const mappings = await api.refundMappings.list();
        setData(current => current && { ...current, mappings });
        setAction(current => mappings.some(m => m.liability_account_id === current?.id) ? current : null);
      } catch (readFailure) {
        setData(null);
        setReadError(errorMessage(readFailure));
        setAction(null);
      }
    } finally {
      setBusy(false);
      setWrites(n => n + 1);
    }
  };

  const startAction = (next: RowAction | null) => {
    setWriteError('');
    setNotice('');
    setAction(next);
  };
  if (!data) return (
    <div className="mt-6">
      {readError ? <div role="alert" className="space-y-2 rounded-lg bg-red-50 p-4 text-sm text-red-800">
        {writeError && <p>{writeError}</p>}
        <p>Could not load refund accounts: {readError}</p>
        <button className={actionClass} onClick={() => { setReadError(''); setReload(n => n + 1); }}>Retry</button>
      </div> : <p role="status">Loading refund accounts…</p>}
    </div>
  );
  const occupiedLiabilities = new Set(data.mappings.map(m => m.liability_account_id));
  const occupiedStores = new Set(data.mappings.map(m => m.store_account_id));
  const freeLiabilities = data.liabilities.filter(a =>
    a.active && !occupiedLiabilities.has(a.id) && a.name.trim().toLowerCase().startsWith('refund'));
  const freeStores = stores.filter(a => a.active && !occupiedStores.has(a.id));
  const liabilityNames = new Map(data.liabilities.map(a => [a.id, accountLabel(a)]));
  const storeNames = new Map(stores.map(a => [a.id, accountLabel(a)]));

  return (
    <fieldset disabled={busy} className="mt-6 min-w-0 space-y-5">
      <legend className="sr-only">Refund accounts</legend>
      <div>
        <h2 className="text-xl font-semibold text-slate-900">Store refund accounts</h2>
        <p className="mt-1 text-sm text-slate-600">Link one Firefly liability to one store expense account. Changes apply to existing purchases, not just future returns. Only liabilities whose name starts with "Refund" are offered.</p>
      </div>
      {writeError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{writeError}</p>}
      <p role="status" className="empty:hidden text-sm font-medium text-slate-700">{busy ? 'Updating association…' : notice}</p>
      <RefundSuggestions hidden={!!action} reload={writes} liabilities={freeLiabilities} stores={freeStores}
        onConfirm={(id, store) => mutate(id, () => api.refundMappings.create(id, store), 'Association confirmed.')} />
      {!action && <section className={panelClass}>
        <h3 className="mb-3 font-semibold text-slate-900">New association</h3>
        <RefundAccountForm key={data.mappings.length} liabilities={freeLiabilities} stores={freeStores}
          onConfirm={(id, store) => mutate(id, () => api.refundMappings.create(id, store), 'Association confirmed.')} />
      </section>}
      <section className="space-y-3">
        <h3 className="font-semibold text-slate-900">Confirmed associations ({data.mappings.length})</h3>
        {!data.mappings.length && <p className="text-sm text-slate-600">No refund accounts are associated yet.</p>}
        {data.mappings.map(({ liability_account_id: id, store_account_id: store, history_status, history_error }) => {
          const liabilityLabel = liabilityNames.get(id) ?? `Liability #${id}`;
          const rowAction = action?.id === id ? action.kind : null;
          return <article key={id} aria-label={liabilityLabel} className={`${panelClass} space-y-3`}>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-slate-600">Refund liability</dt><dd className="font-semibold break-words">{liabilityLabel}</dd></div>
              <div><dt className="text-slate-600">Store expense account</dt><dd className="font-semibold break-words">{storeNames.get(store) ?? `Store #${store}`}</dd></div>
              <div><dt className="text-slate-600">Purchase history</dt>
                <dd className={history_status === 'completed' ? 'text-emerald-800' : 'text-amber-800'}>
                  {history_status === 'completed' ? 'History complete' : history_status === 'pending' ? 'History pending' : 'History incomplete'}
                </dd>
                {history_error && <dd className="break-words text-sm text-amber-800">{history_error}</dd>}
              </div>
            </dl>
            {rowAction === 'change' ? <RefundAccountForm editingId={id} liabilities={[]} stores={freeStores}
              onCancel={() => startAction(null)}
              onConfirm={(_, nextStore) => mutate(id, () => api.refundMappings.update(id, nextStore), 'Store changed.')} />
              : rowAction === 'remove' ? <div className="space-y-2 text-sm">
                <p>Remove this association? Its purchases will be treated normally again. Neither Firefly account will be deleted.</p>
                <div className="flex flex-wrap gap-2">
                  <button className={`${actionClass} text-red-700`} onClick={() => mutate(id, () => api.refundMappings.remove(id), 'Association removed.')}>Confirm removal</button>
                  <button className={actionClass} onClick={() => startAction(null)}>Cancel</button>
                </div>
              </div> : <div className="flex flex-wrap gap-2">
                <button className={actionClass} onClick={() => startAction({ id, kind: 'change' })}>Change store</button>
                <button className={actionClass} onClick={() => startAction({ id, kind: 'remove' })}>Remove</button>
                {history_status !== 'completed' && <button className={actionClass}
                  onClick={() => mutate(id, () => api.refundMappings.retryHistory(id), 'History status updated.')}>Retry history</button>}
              </div>}
          </article>;
        })}
      </section>
    </fieldset>
  );
}

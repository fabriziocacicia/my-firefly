import { useState } from 'react';

type Account = { id: number; name: string };
export const accountLabel = (account: Account) => `${account.name} (#${account.id})`;

const fieldClass = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
export const actionClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';

interface Props {
  liabilities: Account[];
  stores: Account[];
  editingId?: number;
  onCancel?: () => void;
  onConfirm: (liabilityId: number, storeId: number) => void;
}

export function RefundAccountForm({ liabilities, stores, editingId, onCancel, onConfirm }: Props) {
  const [liabilityId, setLiabilityId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const choices = stores.filter(store => accountLabel(store).toLowerCase().includes(query));
  const liability = editingId ?? liabilities.find(account => String(account.id) === liabilityId)?.id;
  const store = choices.find(account => String(account.id) === storeId);

  return (
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (liability !== undefined && store) onConfirm(liability, store.id);
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {editingId === undefined && (
          <label className="text-sm font-medium text-slate-700">
            Liability account
            <select className={fieldClass} value={liability === undefined ? '' : liabilityId}
              disabled={!liabilities.length} onChange={event => setLiabilityId(event.target.value)}>
              <option value="">{liabilities.length ? 'Select a liability account' : 'No unassociated liability accounts'}</option>
              {liabilities.map(account => <option key={account.id} value={account.id}>{accountLabel(account)}</option>)}
            </select>
          </label>
        )}
        <div className="space-y-2">
          <label className="block text-sm font-medium text-slate-700">
            Search stores
            <input type="search" className={fieldClass} placeholder="Store name or Firefly ID" value={search}
              onChange={event => { setSearch(event.target.value); setStoreId(''); }} />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Store expense account
            <select className={fieldClass} value={store ? storeId : ''} disabled={!choices.length}
              onChange={event => setStoreId(event.target.value)}>
              <option value="">{stores.length === 0 ? 'No unassociated store accounts'
                : choices.length === 0 ? 'No available stores match this search.' : 'Select a store'}</option>
              {choices.map(account => <option key={account.id} value={account.id}>{accountLabel(account)}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={liability === undefined || !store}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {editingId === undefined ? 'Confirm association' : 'Confirm change'}
        </button>
        {onCancel && <button type="button" className={actionClass} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

import { useState } from 'react';
import { RotateCcw, Store } from 'lucide-react';
import { AccountCombobox, type Account } from './AccountCombobox';

export const actionClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';
export const panelClass = 'rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Request failed';

interface Props {
  liabilities: Account[];
  stores: Account[];
  editingId?: number;
  onCancel?: () => void;
  onConfirm: (liabilityId: number, storeId: number) => void;
}

export function RefundAccountForm({ liabilities, stores, editingId, onCancel, onConfirm }: Props) {
  const [liabilityId, setLiabilityId] = useState<number | null>(null);
  const [storeId, setStoreId] = useState<number | null>(null);
  const liability = editingId ?? liabilities.find(account => account.id === liabilityId)?.id;
  const store = stores.find(account => account.id === storeId)?.id;

  return (
    <form className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (liability !== undefined && store !== undefined) onConfirm(liability, store);
    }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {editingId === undefined && (
          <AccountCombobox label="Liability account" accounts={liabilities} value={liabilityId} onChange={setLiabilityId}
            icon={RotateCcw} emptyMessage='No unassociated liability accounts named "Refund…"'
            noMatchMessage="No available liability accounts match this search." />
        )}
        <AccountCombobox label="Store expense account" accounts={stores} value={storeId} onChange={setStoreId}
          icon={Store} emptyMessage="No unassociated store accounts" noMatchMessage="No available stores match this search." />
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={liability === undefined || store === undefined}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {editingId === undefined ? 'Confirm association' : 'Confirm change'}
        </button>
        {onCancel && <button type="button" className={actionClass} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

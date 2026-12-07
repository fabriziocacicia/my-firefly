import { useState } from 'react';
import { api } from '../../api/client';
import type { RefundReviewCase } from '../../types';

export function OrphanPriceReview({ item, onDeleted, onFailed }: {
  item: RefundReviewCase;
  onDeleted: () => void;
  onFailed: (message: string) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [deleting, setDeleting] = useState(false);
  const full = selected.length >= item.orphan_count;

  function toggle(id: number) {
    setSelected(current => current.includes(id) ? current.filter(x => x !== id)
      : current.length < item.orphan_count ? [...current, id] : current);
  }

  async function remove() {
    if (deleting || selected.length === 0 || selected.length > item.orphan_count) return;
    const count = selected.length === 1 ? '1 price' : `${selected.length} prices`;
    if (!window.confirm(`Delete ${count} of ${item.description} from the price history? This cannot be undone.`)) return;
    setDeleting(true);
    try {
      await api.fireflySync.deleteOrphanPrices(item.prices.map(p => p.price_record_id).filter(id => selected.includes(id)));
    } catch (err) {
      setDeleting(false);
      setSelected([]);
      onFailed(err instanceof Error ? err.message : 'Failed to delete the prices.');
      return;
    }
    onDeleted();
  }

  return (
    <div className="space-y-2">
      <h4 className="font-semibold text-slate-800">Remaining lines</h4>
      {item.lines.length === 0 ? <p className="text-slate-600">No remaining lines.</p> : (
        <ul className="text-slate-700">
          {item.lines.map(l => (
            <li key={l.receipt_item_id}>Receipt #{l.receipt_id} · Line #{l.receipt_item_id} · Paid €{l.paid_price.toFixed(2)}</li>
          ))}
        </ul>
      )}
      <fieldset disabled={deleting} className="space-y-2">
        <legend className="font-semibold text-slate-800">Prices without a receipt line: {item.orphan_count} of {item.prices.length}.</legend>
        {item.prices.map(p => {
          const label = [`Price #${p.price_record_id}`, `€${p.paid_price.toFixed(2)}`, p.verification_status.replace(/_/g, ' '), p.notes]
            .filter(Boolean).join(' · ');
          const checked = selected.includes(p.price_record_id);
          return (
            <label key={p.price_record_id} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
              <input type="checkbox" checked={checked} disabled={!checked && full}
                onChange={() => toggle(p.price_record_id)} />
              <span>{label}</span>
            </label>
          );
        })}
        <button type="button" disabled={selected.length === 0} onClick={remove}
          className="rounded-lg bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
          {deleting ? 'Deleting...' : 'Delete selected prices'}
        </button>
      </fieldset>
    </div>
  );
}

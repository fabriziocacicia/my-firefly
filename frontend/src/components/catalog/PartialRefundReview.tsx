import { useState } from 'react';
import { api } from '../../api/client';
import type { PartialRefundAnswer, RefundReviewCase } from '../../types';

export function PartialRefundReview({ item, onSaved }: {
  item: RefundReviewCase;
  onSaved: (notice: string) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [basis, setBasis] = useState<'checkout' | 'net' | null>(null);
  const [saving, setSaving] = useState<'confirm' | 'none' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const journal = item.journal_ids[0];
  const isReceipt = item.receipt_id !== null;
  const target = isReceipt ? 'receipt_item_id' : 'purchase_journal_id';
  const chosen = item.candidates.find(c => c[target] !== null && c[target] === selected);

  async function save(kind: 'confirm' | 'none', answer: PartialRefundAnswer, notice: string) {
    if (saving) return;
    setSaving(kind);
    setError(null);
    try {
      await api.fireflySync.answerPartialRefund(journal, answer);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the answer.');
      setSaving(null);
      return;
    }
    onSaved(notice);
  }

  function confirm() {
    const id = chosen?.[target];
    if (id == null || basis === null) return;
    save('confirm', isReceipt ? { receipt_item_id: id, basis } : { purchase_journal_id: id, basis },
      'Partial refund saved.');
  }

  const bases = [
    { value: 'checkout' as const, label: 'Checkout price', price: chosen?.checkout_paid_price ?? null,
      hint: 'The refund was compensation, for example for a defect: the item still cost what was paid at checkout.' },
    { value: 'net' as const, label: 'Net price', price: chosen?.net_paid_price ?? null,
      hint: 'The refund was a discount paid back later: the item really cost what was kept.' },
  ];

  return (
    <fieldset disabled={saving !== null} className="space-y-2">
      <fieldset className="space-y-2">
        <legend className="font-semibold text-slate-800">
          {isReceipt ? 'Which receipt line was partly refunded?' : 'Which purchase was partly refunded?'}
        </legend>
        {item.candidates.map(c => (
          <label key={c[target]} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
            <input type="radio" name={`partial-refund-${journal}`} checked={selected !== null && selected === c[target]}
              onChange={() => { setSelected(c[target]); setError(null); }} />
            <span>
              <strong>{isReceipt ? 'Line' : 'Journal'} #{c[target]}: {c.product_name}</strong> (item #{c.product_id})
              <span className="block text-slate-600">
                Qty {c.quantity} · {isReceipt ? 'Line total' : 'Kept'} €{c.line_total.toFixed(2)}
                {!isReceipt && c.checkout_paid_price !== null && ` · Paid at checkout €${c.checkout_paid_price.toFixed(2)}`}
                {c.regular_price !== null && ` · Regular €${c.regular_price.toFixed(2)}`}
                {c.is_discount && ' · Discounted'}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="font-semibold text-slate-800">Which price should the price history keep?</legend>
        {bases.map(b => (
          <label key={b.value} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
            <input type="radio" name={`partial-refund-basis-${journal}`} checked={basis === b.value}
              onChange={() => { setBasis(b.value); setError(null); }} />
            <span>
              <strong>{b.label}{b.price !== null && ` €${b.price.toFixed(2)}`}</strong>
              <span className="block text-slate-600">{b.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {error && <p role="alert" className="text-rose-700">Could not save: {error} Retry or refresh the reviews.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!chosen || basis === null} onClick={confirm}
          className="rounded-lg bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
          {saving === 'confirm' ? 'Saving...' : 'Confirm partial refund'}
        </button>
        {!isReceipt && <button type="button"
          onClick={() => save('none', { none_of_these: true }, 'Saved: a whole item was returned; the purchases count in full again.')}
          className="rounded-lg border border-slate-300 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {saving === 'none' ? 'Saving...' : 'None of these: it was a whole item returned'}
        </button>}
      </div>
    </fieldset>
  );
}

import { useState } from 'react';
import { api } from '../../api/client';
import type { RefundReviewCase } from '../../types';

export function PartialReturnReview({ item, onSaved }: {
  item: RefundReviewCase;
  onSaved: (notice: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { receipt_item_id: lineId, returned_units: returned, total_units: total } = item;

  async function save(receiptItemId: number) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.fireflySync.confirmPartialReturn(receiptItemId, item.journal_ids);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the returned units.');
      setSaving(false);
      return;
    }
    onSaved('Returned units saved.');
  }

  if (lineId === null || returned === undefined || total === undefined) {
    return <p role="alert" className="text-rose-700">Return details are incomplete. Refresh the reviews before confirming.</p>;
  }

  return (
    <div className="space-y-2">
      <p className="font-semibold text-slate-800">{returned} of {total} units returned</p>
      {error && <p role="alert" className="text-rose-700">Could not save: {error} Retry or refresh the reviews.</p>}
      <button type="button" disabled={saving} onClick={() => save(lineId)}
        className="rounded-lg bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
        {saving ? 'Saving...' : 'Confirm returned units'}
      </button>
    </div>
  );
}

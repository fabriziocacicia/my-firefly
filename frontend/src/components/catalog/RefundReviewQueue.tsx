import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api } from '../../api/client';
import type { RefundReviewCase, RefundReviewPage, StoreFilterOption } from '../../types';
import { OrphanPriceReview } from './OrphanPriceReview';
import { PartialRefundReview } from './PartialRefundReview';
import { PartialReturnReview } from './PartialReturnReview';

const pageSize = 50;
const button = 'rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const reasons: Record<RefundReviewCase['kind'], string> = {
  ambiguous_receipt: 'Several receipt lines match this journal. Only the candidates below are held out of spending and price history until you identify the returned line.',
  partial_receipt: 'Waiting for all payment splits for this line to reach the same refund account. The line remains excluded.',
  partial_merge: 'The whole voucher/card purchase is held out while waiting for the remaining splits at the same refund account.',
  unmatched_receipt: 'No receipt line can be identified for this journal. No line has been selected.',
  unmatched_price: 'The original price observations remain visible because they cannot be traced to a single receipt line.',
  orphan_price: 'This store, day and product has more prices than receipt lines, usually because a Firefly III transaction was deleted. Choose the leftover prices to remove from the price history.',
  partial_refund: 'Part of a purchase in this Firefly III transaction went to the store\'s refund account. The purchases below are held out of spending and price history until you choose which one was partly refunded and which price to keep.',
  partial_return: 'Some units of this receipt line went to the store\'s refund account. The line is held out of spending and price history until you confirm. The kept units keep their unit price.',
};

function ReviewItem({ item, store, onSaved, onFailed }: {
  item: RefundReviewCase;
  store?: string;
  onSaved: (notice: string) => void;
  onFailed: (message: string) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const journal = item.journal_ids[0];
  const canChoose = item.kind === 'ambiguous_receipt' && item.journal_ids.length === 1 && item.candidates.length > 0;

  async function save() {
    if (!canChoose || saving || selected === null || !item.candidates.some(c => c.receipt_item_id === selected)) return;
    setSaving(true);
    setError(null);
    try {
      await api.fireflySync.selectRefundLine(journal, selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the returned line.');
      setSaving(false);
      return;
    }
    onSaved('Returned line saved.');
  }

  return (
    <li className="space-y-2 py-3 text-xs">
      <h3 className="break-words text-sm font-semibold text-slate-900">{item.description}</h3>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-slate-600">
        {item.store_account_id !== null && <span>{store ? `${store} (#${item.store_account_id})` : `Store #${item.store_account_id}`}</span>}
        {item.purchase_date && <time dateTime={item.purchase_date}>{item.purchase_date}</time>}
        {item.amount !== null && <span>€{item.amount.toFixed(2)}</span>}
        {item.journal_ids.map(id => <span key={id}>Journal #{id}</span>)}
        {item.firefly_transaction_id !== null && <span>Firefly transaction #{item.firefly_transaction_id}</span>}
        {item.receipt_id !== null && <span>Receipt #{item.receipt_id}</span>}
        {item.receipt_item_id !== null && <span>Line #{item.receipt_item_id}</span>}
        {item.merge_group_id !== null && <span>Merge group #{item.merge_group_id}</span>}
      </div>
      <p className="text-slate-700">{reasons[item.kind]}</p>
      {item.kind === 'orphan_price' && <OrphanPriceReview item={item} onDeleted={() => onSaved('Prices deleted.')} onFailed={onFailed} />}
      {item.kind === 'partial_refund' && item.journal_ids.length === 1 && item.candidates.length > 0
        && <PartialRefundReview item={item} onSaved={onSaved} />}
      {item.kind === 'partial_return' && <PartialReturnReview item={item} onSaved={onSaved} />}
      {canChoose && (
        <fieldset disabled={saving} className="space-y-2">
          <legend className="font-semibold text-slate-800">Which line was returned?</legend>
          {item.candidates.map(c => (
            <label key={c.receipt_item_id} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
              <input type="radio" name={`refund-${journal}`} checked={selected === c.receipt_item_id}
                onChange={() => { setSelected(c.receipt_item_id); setError(null); }} />
              <span>
                <strong>Line #{c.receipt_item_id}: {c.product_name}</strong> (item #{c.product_id})
                <span className="block text-slate-600">
                  Qty {c.quantity} · Line total €{c.line_total.toFixed(2)}
                  {c.regular_price !== null && ` · Regular €${c.regular_price.toFixed(2)}`}
                  {c.is_discount && ' · Discounted'}
                </span>
              </span>
            </label>
          ))}
          {error && <p role="alert" className="text-rose-700">Could not save: {error} Retry or refresh the reviews.</p>}
          <button type="button" disabled={saving || selected === null} onClick={save}
            className="rounded-lg bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
            {saving ? 'Saving...' : 'Confirm returned line'}
          </button>
        </fieldset>
      )}
    </li>
  );
}

export function RefundReviewQueue({ count, onCountChange, syncTime, stores, onSaved }: {
  count?: number;
  onCountChange: (total: number) => void;
  syncTime?: string | null;
  stores: StoreFilterOption[];
  onSaved: () => void;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<RefundReviewPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setPage(null);
    setError(null);
    api.fireflySync.getRefundReviews(pageSize, offset, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      onCountChange(result.total);
      if (offset > 0 && offset >= result.total) {
        setOffset(Math.floor(Math.max(0, result.total - 1) / pageSize) * pageSize);
      } else {
        setPage(result);
      }
    }).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Failed to load receipt reviews.');
    });
    return () => controller.abort();
  }, [open, offset, revision, onCountChange, syncTime]);

  function reload() {
    setRevision(n => n + 1);
    refreshButton.current?.focus();
  }

  function saved(message: string) {
    setNotice(message);
    setFailure(null);
    reload();
    onSaved();
  }

  function failed(message: string) {
    setNotice('');
    setFailure(message);
    reload();
  }

  const total = open ? page?.total : count;
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h2>
        <button type="button" aria-expanded={open} aria-controls={panelId}
          className="flex w-full items-center gap-2 text-left text-sm font-bold text-slate-900"
          onClick={() => { setOpen(!open); setOffset(0); setPage(null); setError(null); setNotice(''); setFailure(null); }}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          Receipt reviews{total !== undefined && ` (${total})`}
        </button>
      </h2>
      <div id={panelId} hidden={!open}>
        {open && <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">Refunds and leftover prices from all stores. Changes are saved locally only; Firefly III and archived receipts stay unchanged.</p>
            <button type="button" ref={refreshButton} className={button} onClick={() => { setFailure(null); setRevision(n => n + 1); }}>Refresh reviews</button>
          </div>
          {notice && <p role="status" className="mt-2 text-xs text-emerald-800">{notice}</p>}
          {failure && <p role="alert" className="mt-2 text-xs text-rose-700">Could not delete the prices: {failure} The reviews were reloaded; check the current prices before trying again.</p>}
          {error ? <p role="alert" className="mt-3 text-sm text-rose-700">Could not load receipt reviews: {error}</p>
            : !page ? <p role="status" className="mt-3 text-sm text-slate-600">Loading receipt reviews...</p>
            : page.total === 0 ? <p role="status" className="mt-3 text-sm text-slate-600">Nothing to review.</p>
            : <>
              <ul className="divide-y divide-slate-200">
                {page.items.map(item => (
                  <ReviewItem key={`${item.kind}:${item.journal_ids}:${item.receipt_id}:${item.receipt_item_id}:${item.merge_group_id}:${item.prices.map(p => p.price_record_id)}`}
                    item={item} store={stores.find(s => s.account_id === item.store_account_id)?.name} onSaved={saved} onFailed={failed} />
                ))}
              </ul>
              <nav aria-label="Receipt review pages" className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span>{offset + 1}–{offset + page.items.length} of {page.total}</span>
                {page.total > pageSize && <>
                  <button type="button" className={button} disabled={offset === 0}
                    onClick={() => setOffset(offset - pageSize)}>Previous page</button>
                  <button type="button" className={button} disabled={offset + pageSize >= page.total}
                    onClick={() => setOffset(offset + pageSize)}>Next page</button>
                </>}
              </nav>
            </>}
        </>}
      </div>
    </section>
  );
}

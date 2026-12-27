import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { api } from '../../api/client';
import type { OrphanPrice, OrphanPriceLine, RefundReviewCase } from '../../types';
import { FireflyBacklogTab } from './FireflyBacklogTab';
import { RefundReviewQueue } from './RefundReviewQueue';

const ambiguous: RefundReviewCase = {
  kind: 'ambiguous_receipt', journal_ids: [551], firefly_transaction_id: 55,
  store_account_id: 20, purchase_date: '2026-01-21', description: 'Apples', amount: 5,
  receipt_id: 10, receipt_item_id: null, merge_group_id: null,
  candidates: [41, 42].map(id => ({
    receipt_item_id: id, purchase_journal_id: null, product_id: 3, product_name: 'Apples', quantity: 1,
    line_total: 5, regular_price: 6, is_discount: true, checkout_paid_price: null, net_paid_price: null,
  })),
  lines: [], prices: [], orphan_count: 0,
};

const partialRefund: RefundReviewCase = {
  ...ambiguous, kind: 'partial_refund', journal_ids: [561], firefly_transaction_id: 56,
  description: 'Olive oil refund', amount: 3, receipt_id: null,
  candidates: [
    { receipt_item_id: null, purchase_journal_id: 501, product_id: 3, product_name: 'Olive oil', quantity: 1,
      line_total: 7, regular_price: null, is_discount: false, checkout_paid_price: 10, net_paid_price: 7 },
    { receipt_item_id: null, purchase_journal_id: 502, product_id: 4, product_name: 'Bread', quantity: 2,
      line_total: 2, regular_price: 2.5, is_discount: true, checkout_paid_price: 5, net_paid_price: 2 },
  ],
};

const receiptPartialRefund: RefundReviewCase = {
  ...partialRefund, receipt_id: 10,
  candidates: [41, 42].map((id, index) => ({
    receipt_item_id: id, purchase_journal_id: null, product_id: 3, product_name: 'Olive oil',
    quantity: index + 1, line_total: 10, regular_price: null, is_discount: false,
    checkout_paid_price: 10 / (index + 1), net_paid_price: 7 / (index + 1),
  })),
};

const partialReturn: RefundReviewCase = {
  ...ambiguous, kind: 'partial_return', journal_ids: [551, 553], receipt_item_id: 41,
  amount: 10, returned_units: 2, total_units: 3,
  candidates: [{ ...ambiguous.candidates[0], quantity: 3, line_total: 15 }],
};

const price = (id: number, paid = 5, status = 'verified', notes: string | null = 'Spesa'): OrphanPrice =>
  ({ price_record_id: id, paid_price: paid, verification_status: status, notes });
const line: OrphanPriceLine = { receipt_id: 12, receipt_item_id: 41, paid_price: 5 };

function orphanCase(purchase_date: string, prices: OrphanPrice[], lines: OrphanPriceLine[] = []): RefundReviewCase {
  return {
    ...ambiguous, kind: 'orphan_price', journal_ids: [], firefly_transaction_id: null, purchase_date,
    description: 'Mele Rosse Bio', amount: null, receipt_id: null, candidates: [],
    lines, prices, orphan_count: prices.length - lines.length,
  };
}

function openQueue(onSaved = vi.fn(), onCountChange = vi.fn()) {
  render(<RefundReviewQueue onSaved={onSaved} onCountChange={onCountChange} stores={[{ account_id: 20, name: 'Test Store', count: 1 }]} />);
  fireEvent.click(screen.getByRole('button', { name: /receipt reviews/i }));
}

describe('receipt reviews in the catalog', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lets the user retry the exact line and refreshes the queue and catalog only after a successful save', async () => {
    const read = vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [ambiguous] })
      .mockResolvedValue({ total: 0, items: [] });
    const save = vi.spyOn(api.fireflySync, 'selectRefundLine')
      .mockRejectedValueOnce(new Error('Choice not accepted'))
      .mockResolvedValue(undefined);
    const onSaved = vi.fn();
    openQueue(onSaved);

    const choices = await screen.findAllByRole('radio') as HTMLInputElement[];
    expect(choices.map(c => c.checked)).toEqual([false, false]);
    expect(screen.getByText(/Test Store/)).toBeTruthy();
    expect(screen.getByText(/Journal #551/)).toBeTruthy();
    const saveButton = screen.getByRole('button', { name: /confirm returned line/i }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    const second = screen.getByRole('radio', { name: /line #42/i }) as HTMLInputElement;
    fireEvent.click(second);
    fireEvent.click(saveButton);
    expect((await screen.findByRole('alert')).textContent).toContain('Choice not accepted');
    expect(second.checked).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.click(saveButton);
    await screen.findByText(/nothing to review/i);
    expect(save.mock.calls).toEqual([[551, 42], [551, 42]]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('explains partial and unattributable cases without offering any line choice', async () => {
    const kinds = ['partial_merge', 'partial_receipt', 'unmatched_receipt', 'unmatched_price'] as const;
    const items = kinds.map((kind, i) => ({
      ...ambiguous, kind, description: `Notice ${i}`, receipt_item_id: i + 1, candidates: [],
      journal_ids: kind === 'unmatched_price' ? [] : [551, 552],
    }));
    vi.spyOn(api.fireflySync, 'getRefundReviews').mockResolvedValue({ total: items.length, items });
    openQueue();
    await screen.findByText('Notice 3');
    expect(screen.getByText(/whole voucher\/card purchase/i)).toBeTruthy();
    expect(screen.getByText(/all payment splits for this line/i)).toBeTruthy();
    expect(screen.getByText(/no receipt line can be identified/i)).toBeTruthy();
    expect(screen.getByText(/price observations remain visible/i)).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /confirm returned line/i })).toBeNull();
  });

  it('does not present a failed read as an empty queue, and can retry it', async () => {
    vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue({ total: 0, items: [] });
    openQueue();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load receipt reviews: Unavailable');
    expect(screen.queryByText(/nothing to review/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /refresh reviews/i }));
    await screen.findByText(/nothing to review/i);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries only the read if saving succeeds but refreshing fails', async () => {
    vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [ambiguous] })
      .mockRejectedValueOnce(new Error('Refresh unavailable'))
      .mockResolvedValue({ total: 0, items: [] });
    const save = vi.spyOn(api.fireflySync, 'selectRefundLine').mockResolvedValue(undefined);
    openQueue();
    fireEvent.click(await screen.findByRole('radio', { name: /line #42/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm returned line/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('Refresh unavailable');
    expect(screen.getByText('Returned line saved.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /confirm returned line/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /refresh reviews/i }));
    await screen.findByText(/nothing to review/i);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('updates the collapsed backlog badge when another reviewer has already resolved the case', async () => {
    vi.spyOn(api.fireflySync, 'getStatus').mockResolvedValue({
      total_cached_splits: 1, ignored_count: 0, unassociated_count: 0,
    });
    vi.spyOn(api.fireflySync, 'getBacklog').mockResolvedValue({
      total_unassociated: 0, ignored_count: 0, linked_count: 0, refund_review_count: 1,
      groups: [], category_counts: [],
    });
    vi.spyOn(api.fireflySync, 'syncTransactions').mockResolvedValue({
      mode: 'incremental', status: 'skipped_cooldown', splits_upserted: 0,
    });
    vi.spyOn(api.fireflySync, 'getRefundReviews').mockResolvedValue({ total: 0, items: [] });
    render(<FireflyBacklogTab products={[]} jobs={[]} jobsByProductId={{}} onJobStarted={vi.fn()}
      filters={{}} onFiltersChange={vi.fn()} search="" onSearchChange={vi.fn()}
      onDismissJob={vi.fn()} onDataChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Receipt reviews (1)' }));
    await screen.findByText(/nothing to review/i);
    fireEvent.click(screen.getByRole('button', { name: 'Receipt reviews (0)' }));
    expect(screen.getByRole('button', { name: 'Receipt reviews (0)' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('returns to the previous page when the last case on the last page disappears', async () => {
    const notes = Array.from({ length: 50 }, (_, i): RefundReviewCase => ({
      ...ambiguous, kind: 'unmatched_receipt', journal_ids: [i + 1], candidates: [],
    }));
    let resolved = false;
    vi.spyOn(api.fireflySync, 'getRefundReviews').mockImplementation(async (limit, offset) => {
      const all = resolved ? notes : [...notes, ambiguous];
      return { total: all.length, items: all.slice(offset, offset + limit) };
    });
    vi.spyOn(api.fireflySync, 'selectRefundLine').mockImplementation(async () => { resolved = true; });
    openQueue();
    fireEvent.click(await screen.findByRole('button', { name: /next page/i }));
    fireEvent.click(await screen.findByRole('radio', { name: /line #41/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm returned line/i }));
    await waitFor(() => {
      const nav = screen.getByRole('navigation', { name: /receipt review pages/i });
      expect(within(nav).getByText('1–50 of 50')).toBeTruthy();
    });
    expect(screen.queryByText(/nothing to review/i)).toBeNull();
  });

  it('deletes only a confirmed selection of orphaned prices, never more than the orphan count', async () => {
    const item = orphanCase('2024-02-01', [price(7), price(8, 5, 'needs_review', null), price(9, 4.2)], [line]);
    const read = vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [item] })
      .mockResolvedValue({ total: 0, items: [] });
    const remove = vi.spyOn(api.fireflySync, 'deleteOrphanPrices').mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const onSaved = vi.fn();
    const onCountChange = vi.fn();
    openQueue(onSaved, onCountChange);

    const boxes = await screen.findAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map(b => b.checked)).toEqual([false, false, false]);
    expect(screen.getByText('Mele Rosse Bio')).toBeTruthy();
    expect(screen.getByText(/Test Store/)).toBeTruthy();
    expect(screen.getByText('Receipt #12 · Line #41 · Paid €5.00')).toBeTruthy();
    expect(screen.getByText('Prices without a receipt line: 2 of 3.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Price #7 · €5.00 · verified · Spesa' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Price #8 · €5.00 · needs review' })).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    const deleteButton = screen.getByRole('button', { name: /delete selected prices/i }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(true);

    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[2]);
    expect(boxes.map(b => b.disabled)).toEqual([false, true, false]);
    fireEvent.click(boxes[1]);
    expect(boxes[1].checked).toBe(false);

    fireEvent.click(deleteButton);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(boxes.map(b => b.checked)).toEqual([true, false, true]);

    fireEvent.click(deleteButton);
    await screen.findByText(/nothing to review/i);
    expect(confirm.mock.calls[1][0]).toContain('2 prices');
    expect(remove.mock.calls).toEqual([[[7, 9]]]);
    expect(screen.getByText('Prices deleted.')).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(onCountChange.mock.calls.at(-1)).toEqual([0]);
  });

  it('reports a rejected deletion and reloads the case with its current prices', async () => {
    const shown = orphanCase('2024-02-01', [price(7), price(8), price(9)], [line]);
    const current = orphanCase('2024-02-01', [price(7), price(8)], [line]);
    vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [shown] })
      .mockResolvedValue({ total: 1, items: [current] });
    const remove = vi.spyOn(api.fireflySync, 'deleteOrphanPrices')
      .mockRejectedValue(new Error('These prices are no longer surplus legacy prices of one store, day and product'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onSaved = vi.fn();
    openQueue(onSaved);

    const boxes = await screen.findAllByRole('checkbox');
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    fireEvent.click(screen.getByRole('button', { name: /delete selected prices/i }));

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(2));
    const alert = screen.getByRole('alert').textContent;
    expect(alert).toContain('no longer surplus legacy prices');
    expect(alert).toContain('reloaded');
    expect(screen.getByText('Prices without a receipt line: 1 of 2.')).toBeTruthy();
    expect(screen.getAllByRole('checkbox').map(b => (b as HTMLInputElement).checked)).toEqual([false, false]);
    expect(remove.mock.calls).toEqual([[[7, 8]]]);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('keeps two orphan cases apart and says when no lines remain', async () => {
    const error = vi.spyOn(console, 'error');
    const items = [orphanCase('2024-02-01', [price(7), price(8)], [line]), orphanCase('2024-02-02', [price(9), price(10)])];
    vi.spyOn(api.fireflySync, 'getRefundReviews').mockResolvedValue({ total: 2, items });
    openQueue();
    expect(await screen.findAllByRole('checkbox')).toHaveLength(4);
    expect(screen.getByText('No remaining lines.')).toBeTruthy();
    expect(screen.getByText('Prices without a receipt line: 2 of 2.')).toBeTruthy();
    expect(error.mock.calls.filter(args => String(args[0]).includes('same key'))).toEqual([]);
  });

  it('confirms a partial refund only once a purchase and a price are chosen, and retries a failed save', async () => {
    const read = vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [partialRefund] })
      .mockResolvedValue({ total: 0, items: [] });
    const answer = vi.spyOn(api.fireflySync, 'answerPartialRefund')
      .mockRejectedValueOnce(new Error('Choice not accepted'))
      .mockResolvedValue(undefined);
    const onSaved = vi.fn();
    openQueue(onSaved);

    const radios = await screen.findAllByRole('radio') as HTMLInputElement[];
    expect(radios.map(r => r.checked)).toEqual([false, false, false, false]);
    expect(screen.getByText(/held out of spending and price history until you choose/i)).toBeTruthy();
    expect(screen.getByText(/Qty 1 · Kept €7\.00 · Paid at checkout €10\.00/)).toBeTruthy();
    expect(screen.getByText(/Qty 2 · Kept €2\.00 · Paid at checkout €5\.00 · Regular €2\.50 · Discounted/)).toBeTruthy();
    const confirm = screen.getByRole('button', { name: /confirm partial refund/i }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: /journal #501: olive oil/i }));
    expect(confirm.disabled).toBe(true);
    expect(screen.getByRole('radio', { name: /checkout price €10\.00/i })).toBeTruthy();
    const net = screen.getByRole('radio', { name: /net price €7\.00/i }) as HTMLInputElement;
    fireEvent.click(net);
    expect(confirm.disabled).toBe(false);

    fireEvent.click(confirm);
    expect((await screen.findByRole('alert')).textContent).toContain('Choice not accepted');
    expect(net.checked).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);

    fireEvent.click(confirm);
    await screen.findByText(/nothing to review/i);
    expect(answer.mock.calls).toEqual([
      [561, { purchase_journal_id: 501, basis: 'net' }],
      [561, { purchase_journal_id: 501, basis: 'net' }],
    ]);
    expect(screen.getByText('Partial refund saved.')).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('answers None of these without choosing a purchase or a price', async () => {
    vi.spyOn(api.fireflySync, 'getRefundReviews')
      .mockResolvedValueOnce({ total: 1, items: [partialRefund] })
      .mockResolvedValue({ total: 0, items: [] });
    const answer = vi.spyOn(api.fireflySync, 'answerPartialRefund').mockResolvedValue(undefined);
    const onSaved = vi.fn();
    openQueue(onSaved);

    fireEvent.click(await screen.findByRole('button', { name: /none of these: it was a whole item returned/i }));
    await screen.findByText(/nothing to review/i);
    expect(answer.mock.calls).toEqual([[561, { none_of_these: true }]]);
    expect(screen.getByText(/saved: a whole item was returned/i)).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('confirms exactly the returned units without a price choice, retaining the case on failure', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ total: 1, items: [partialReturn] }))
      .mockResolvedValueOnce(Response.json({ detail: 'This line is not awaiting that set of returned units' }, { status: 409 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ total: 0, items: [] }));
    const onSaved = vi.fn();
    const onCountChange = vi.fn();
    openQueue(onSaved, onCountChange);

    expect(await screen.findByText('2 of 3 units returned')).toBeTruthy();
    expect(screen.getByText(/kept units keep their unit price/i)).toBeTruthy();
    expect(screen.getByText('Line #41')).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /none of these|confirm partial refund/i })).toHaveLength(0);
    const confirm = screen.getByRole('button', { name: 'Confirm returned units' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect((await screen.findByRole('alert')).textContent).toContain('not awaiting that set of returned units');
    expect(screen.getByText('2 of 3 units returned')).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);

    fireEvent.click(confirm);
    const saving = screen.getByRole('button', { name: 'Saving...' }) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
    fireEvent.click(saving);
    await screen.findByText(/nothing to review/i);
    const writes = fetch.mock.calls.filter(([, options]) => options?.method === 'PUT');
    expect(writes.map(([path, options]) => [path, JSON.parse(String(options?.body))])).toEqual([
      ['/api/v1/firefly-sync/backlog/refund-reviews/lines/41/partial-return', { journal_ids: [551, 553] }],
      ['/api/v1/firefly-sync/backlog/refund-reviews/lines/41/partial-return', { journal_ids: [551, 553] }],
    ]);
    expect(screen.getByText('Returned units saved.')).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onCountChange.mock.calls.at(-1)).toEqual([0]);
    expect(document.activeElement === screen.getByRole('button', { name: /refresh reviews/i })).toBe(true);
  });

  it('uses the refreshed full set of returned units and retries only reads after a successful save', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ total: 1, items: [
        { ...partialReturn, journal_ids: [551], returned_units: 1, amount: 5 },
      ] }))
      .mockResolvedValueOnce(Response.json({ detail: 'The set of returned units changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ total: 1, items: [partialReturn] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ detail: 'Refresh unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ total: 0, items: [] }));
    openQueue();
    expect(await screen.findByText('1 of 3 units returned')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm returned units' }));
    expect((await screen.findByRole('alert')).textContent).toContain('set of returned units changed');
    fireEvent.click(screen.getByRole('button', { name: /refresh reviews/i }));
    await screen.findByText('2 of 3 units returned');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm returned units' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Refresh unavailable');
    expect(screen.getByText('Returned units saved.')).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Confirm returned units' })).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /refresh reviews/i }));
    await screen.findByText(/nothing to review/i);
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'PUT')
      .map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
      { journal_ids: [551] }, { journal_ids: [551, 553] },
    ]);
  });

  for (const basis of ['checkout', 'net'] as const) {
    it(`confirms the selected receipt line with its ${basis} price, without a None of these answer`, async () => {
      const read = vi.spyOn(api.fireflySync, 'getRefundReviews')
        .mockResolvedValueOnce({ total: 1, items: [receiptPartialRefund] })
        .mockResolvedValue({ total: 0, items: [] });
      const answer = vi.spyOn(api.fireflySync, 'answerPartialRefund')
        .mockRejectedValueOnce(new Error('This journal is not awaiting that receipt partial refund answer'))
        .mockResolvedValue(undefined);
      const onSaved = vi.fn();
      openQueue(onSaved);

      const radios = await screen.findAllByRole('radio') as HTMLInputElement[];
      expect(radios.map(r => r.checked)).toEqual([false, false, false, false]);
      expect(screen.queryAllByRole('button', { name: /none of these/i }).length).toBe(0);
      expect(screen.getByText('Which receipt line was partly refunded?')).toBeTruthy();
      expect(screen.getByText('Qty 2 · Line total €10.00')).toBeTruthy();
      const confirm = screen.getByRole('button', { name: /confirm partial refund/i }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);

      fireEvent.click(screen.getByRole('radio', { name: basis === 'checkout' ? /checkout price/i : /net price/i }));
      expect(confirm.disabled).toBe(true);
      fireEvent.click(screen.getByRole('radio', { name: /line #41: olive oil/i }));
      expect(screen.getByRole('radio', { name: /net price €7\.00/i })).toBeTruthy();
      const secondLine = screen.getByRole('radio', { name: /line #42: olive oil/i }) as HTMLInputElement;
      fireEvent.click(secondLine);
      expect(screen.getByRole('radio', { name: /checkout price €5\.00/i })).toBeTruthy();
      expect(screen.getByRole('radio', { name: /net price €3\.50/i })).toBeTruthy();
      expect(confirm.disabled).toBe(false);

      fireEvent.click(confirm);
      expect((await screen.findByRole('alert')).textContent).toContain('not awaiting that receipt partial refund answer');
      expect(secondLine.checked).toBe(true);
      expect(onSaved).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(1);

      fireEvent.click(confirm);
      await screen.findByText(/nothing to review/i);
      expect(answer.mock.calls).toEqual([
        [561, { receipt_item_id: 42, basis }],
        [561, { receipt_item_id: 42, basis }],
      ]);
      expect(screen.getByText('Partial refund saved.')).toBeTruthy();
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  }
});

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
    receipt_item_id: id, product_id: 3, product_name: 'Apples', quantity: 1,
    line_total: 5, regular_price: 6, is_discount: true,
  })),
  lines: [], prices: [], orphan_count: 0,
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
});

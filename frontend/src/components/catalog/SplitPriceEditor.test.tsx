import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../../api/client';
import type { PriceRecord } from '../../types';
import { SplitPriceEditor } from './SplitPriceEditor';

function openEditor() {
  // Price history can show a refund-adjusted price (EUR 7) for a stored EUR 10 observation.
  render(<SplitPriceEditor priceRecordId={5} paidPrice={7} regularPrice={7} isDiscount={false}
    quantity={1} unit="pcs" normalizedUnitPrice={7} onSaved={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /edit/i }));
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
}

describe('SplitPriceEditor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('leaves the regular price of an undiscounted price to the stored observation', async () => {
    const update = vi.spyOn(api.prices, 'update').mockResolvedValue({} as PriceRecord);
    openEditor();
    fireEvent.click(screen.getByRole('button', { name: /save & verify/i }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]).toEqual([5, { quantity: 2, unit: 'pcs', is_discount: false, confirm_verified: true }]);
  });

  it('keeps comma drafts while recalculating in both directions and saves the discount', async () => {
    const update = vi.spyOn(api.prices, 'update').mockResolvedValue({} as PriceRecord);
    openEditor();
    const quantity = screen.getByLabelText<HTMLInputElement>('Quantity');
    const unitPrice = screen.getByLabelText<HTMLInputElement>('Unit price');
    fireEvent.change(quantity, { target: { value: '2,5' } });
    expect(unitPrice.value).toBe('2.8');
    fireEvent.change(unitPrice, { target: { value: '2,' } });
    expect(unitPrice.value).toBe('2,');
    expect(quantity.value).toBe('3.5');
    fireEvent.change(unitPrice, { target: { value: '2,80' } });
    expect(quantity.value).toBe('2.5');
    fireEvent.click(screen.getByRole('checkbox', { name: /discount/i }));
    fireEvent.change(screen.getByLabelText('Regular price'), { target: { value: '15,50' } });
    fireEvent.click(screen.getByRole('button', { name: /save & verify/i }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]).toEqual([5,
      { quantity: 2.5, unit: 'pcs', is_discount: true, regular_price: 15.5, confirm_verified: true }]);
  });

  it('re-verifies a stored per-kg regular price with more than two decimals', async () => {
    const update = vi.spyOn(api.prices, 'update').mockResolvedValue({} as PriceRecord);
    // Receipts store regular_price as round(regular_total / quantity, 4): EUR 18.50 for 0.775 kg.
    render(<SplitPriceEditor priceRecordId={9} paidPrice={20} regularPrice={23.871} isDiscount
      quantity={0.775} unit="kg" normalizedUnitPrice={20} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /edit/i }));
    expect(screen.getByLabelText('Regular price').getAttribute('aria-invalid')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /save & verify/i }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]).toEqual([9,
      { quantity: 0.775, unit: 'kg', is_discount: true, regular_price: 23.871, confirm_verified: true }]);
  });

  it('does not verify a stale quantity after a malformed unit price', () => {
    const update = vi.spyOn(api.prices, 'update').mockResolvedValue({} as PriceRecord);
    openEditor();
    const price = screen.getByLabelText('Unit price');
    fireEvent.change(price, { target: { value: '15,,5' } });
    expect(price.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /save & verify/i }));
    expect(update).not.toHaveBeenCalled();
  });
});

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

  it('sends the regular price the user enters for a discount', async () => {
    const update = vi.spyOn(api.prices, 'update').mockResolvedValue({} as PriceRecord);
    openEditor();
    fireEvent.click(screen.getByRole('checkbox', { name: /discount/i }));
    fireEvent.change(screen.getByLabelText('Regular price'), { target: { value: '12' } });
    // happy-dom wrongly reports a step mismatch for step="0.01", so submit without its validation.
    fireEvent.submit(screen.getByRole('button', { name: /save & verify/i }).closest('form')!);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]).toEqual([5,
      { quantity: 2, unit: 'pcs', is_discount: true, regular_price: 12, confirm_verified: true }]);
  });
});

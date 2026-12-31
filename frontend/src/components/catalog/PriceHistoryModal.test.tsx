import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import { Product } from '../../types';
import { PriceHistoryModal } from './PriceHistoryModal';

describe('PriceHistoryModal', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('uses the receipt total in both calculator directions even after a weight correction', async () => {
    const record = {
      id: 9, product_id: 1, firefly_account_id: 50, recorded_date: '2026-12-30',
      source_type: 'receipt', quantity: 1, unit: 'kg', paid_price: 20, regular_price: 23.871,
      is_discount: true, receipt_line_total: 15.50, normalized_unit_price: 15.50,
    };
    vi.spyOn(api.prices, 'getHistory').mockResolvedValue({
      product_id: 1, product_name: 'Mele', default_unit: 'kg',
      analysis: null, records: [record], refund_merge_groups: [],
    });
    render(<PriceHistoryModal isOpen product={{ id: 1, name: 'Mele' } as Product}
      onClose={vi.fn()} onDataChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const quantity = screen.getByLabelText<HTMLInputElement>('Quantity');
    const price = screen.getByLabelText<HTMLInputElement>('Unit price');
    fireEvent.change(quantity, { target: { value: '0,775' } });
    expect(price.value).toBe('20');
    fireEvent.change(price, { target: { value: '31,00' } });
    expect(quantity.value).toBe('0.5');
    expect(screen.getByLabelText<HTMLInputElement>('Regular price').value).toBe('23.871');
  });

  it('closes on Escape and moves focus into the dialog', async () => {
    vi.spyOn(api.prices, 'getHistory').mockResolvedValue({ analysis: null, records: [] });
    const onClose = vi.fn();
    await act(async () => {
      render(
        <PriceHistoryModal
          isOpen
          product={{ id: 1, name: 'Pasta' } as Product}
          onClose={onClose}
          onDataChanged={vi.fn()}
        />
      );
    });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close modal' }));

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

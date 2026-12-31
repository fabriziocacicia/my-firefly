import { afterEach, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import * as storage from 'idb-keyval';
import { api } from '../../api/client';
import { ReceiptWorkbenchProvider, useReceiptWorkbench } from '../../context/ReceiptWorkbenchContext';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
import { CardStreamView } from './CardStreamView';
import { TabularGridView } from './TabularGridView';

function Draft() {
  const { draftItems } = useReceiptWorkbench();
  return <output>{JSON.stringify(draftItems)}</output>;
}

afterEach(() => {
  mock.restore();
  window.localStorage.removeItem('firefly_receipt_draft');
});

for (const View of [CardStreamView, TabularGridView]) {
  it(`${View.name} previews and commits comma weights and prices without accepting malformed input`, async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    spyOn(api.products, 'list').mockResolvedValue([{
      id: 3, name: 'Pears', sale_mode: 'loose_weight', default_unit: 'kg',
      unit_size: 1, pack_count: 1, package_size: 1, tags: [],
    }]);
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.assetAccounts.all, []);
    await act(async () => {
      render(
        <AppQueryProvider client={client} disablePersistence>
          <ReceiptWorkbenchProvider><View /><Draft /></ReceiptWorkbenchProvider>
        </AppQueryProvider>
      );
    });
    const draft = () => JSON.parse(screen.getByRole('status').textContent!);
    const weight = screen.getByDisplayValue<HTMLInputElement>('1');
    expect(weight.inputMode).toBe('numeric');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Pears' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /^Pears/ }));
    const price = screen.getByPlaceholderText<HTMLInputElement>('0.00');
    const regular = screen.getByPlaceholderText<HTMLInputElement>(/^Same/);
    for (const field of [weight, price, regular]) {
      expect(field.type).toBe('text');
      expect(field.inputMode).toBe('decimal');
      expect(field.autocomplete).toBe('off');
    }
    fireEvent.change(weight, { target: { value: '0,775' } });
    fireEvent.change(price, { target: { value: '15,' } });
    expect(price.value).toBe('15,');
    fireEvent.change(price, { target: { value: '15,50' } });
    expect(screen.getByText(/€20.00\/kg/)).toBeTruthy();
    fireEvent.change(regular, { target: { value: '18,,5' } });
    expect(regular.getAttribute('aria-invalid')).toBe('true');
    fireEvent.keyDown(regular, { key: 'Enter' });
    expect(draft()).toEqual([]);
    fireEvent.change(regular, { target: { value: '18,50' } });
    fireEvent.keyDown(regular, { key: 'Enter' });
    expect(draft()[0]).toMatchObject({
      quantity: 0.775, total_price: 15.5, regular_price: 18.5, is_discount: true,
    });
    if (View === TabularGridView) {
      const committed = screen.getByDisplayValue<HTMLInputElement>('15.5');
      fireEvent.focus(committed);
      fireEvent.change(committed, { target: { value: '16,' } });
      expect(committed.value).toBe('16,');
      fireEvent.change(committed, { target: { value: '16,75' } });
      fireEvent.change(committed, { target: { value: '17,,2' } });
      expect(committed.getAttribute('aria-invalid')).toBe('true');
      expect(draft()[0].total_price).toBe(16.75);
      fireEvent.blur(committed);
      expect(committed.value).toBe('16.75');
    }
  });
}

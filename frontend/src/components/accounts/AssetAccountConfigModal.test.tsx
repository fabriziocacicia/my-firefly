import { afterEach, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import { AssetAccountConfigModal } from './AssetAccountConfigModal';

afterEach(() => mock.restore());

it('accepts comma voucher values but rejects malformed values and fractions of a cent', async () => {
  const update = spyOn(api.assetAccounts, 'updateMetadata').mockResolvedValue({});
  render(<AssetAccountConfigModal
    account={{ id: 1, name: 'Tickets', asset_type: 'meal_voucher', current_balance: '0',
      is_exact_multiple: true, balance_discrepancy: 0 }}
    revenueAccounts={[]} onClose={mock()} onSaved={async () => {}}
  />);
  const value = screen.getByLabelText(/Single Voucher Value/);
  const save = screen.getByRole('button', { name: 'Save Configuration' });
  for (const invalid of ['15,,5', '0,001', '0']) {
    fireEvent.change(value, { target: { value: invalid } });
    expect(value.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(save);
    expect(update).not.toHaveBeenCalled();
  }
  fireEvent.change(value, { target: { value: '15,50' } });
  await act(async () => { fireEvent.click(save); });
  expect(update.mock.calls[0][1].voucher_unit_value).toBe(15.5);
});

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { FireflyAssetAccount } from '../types';
import { AppQueryProvider, createTestQueryClient } from '../lib/queryClient';
import { queryKeys } from '../lib/queryKeys';
import { WorkflowsPage } from './WorkflowsPage';

afterEach(() => {
  cleanup();
  const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
  if (maybeSpy.mockRestore) {
    maybeSpy.mockRestore();
  }
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('WorkflowsPage', () => {
  it('requires an explicit replacement when a selected payment account disappears on refresh', async () => {
    const client = createTestQueryClient();
    const tickets = { id: 10, name: 'Tickets' };
    client.setQueryData(queryKeys.assetAccounts.all, [tickets, { id: 11, name: 'Old card' }]);
    const payments: number[] = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('expense-accounts/search')) return jsonResponse([{ id: 301, name: 'Coop' }]);
      if (String(input).endsWith('/meal-voucher-split')) {
        payments.push(JSON.parse(String(init?.body)).card_account_id);
        return jsonResponse({ ticket_amount: 5.16, card_remainder: 9.84 });
      }
      return jsonResponse([]);
    });
    render(<AppQueryProvider client={client} disablePersistence><WorkflowsPage /></AppQueryProvider>);
    const input = screen.getByPlaceholderText('Search store / expense account...');
    fireEvent.change(input, { target: { value: 'Coop' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Coop/ }));
    const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Create Both Transactions in Firefly' });
    expect(submit.disabled).toBe(false);
    const warning = spyOn(window, 'alert').mockImplementation(() => {});
    try {
      act(() => {
        client.setQueryData(queryKeys.assetAccounts.all, [{ id: 12, name: 'New card' }, tickets]);
        fireEvent.submit(submit.form!);
      });
      expect(warning).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
    expect(payments).toEqual([]);
    await screen.findAllByRole('option', { name: 'New card' });
    fireEvent.submit(submit.form!);
    expect(payments).toEqual([]);
    expect(submit.disabled).toBe(true);
    const card = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Remaining Balance Card / Cash Account' });
    expect(card.value).toBe('');
    fireEvent.change(card, { target: { value: '12' } });
    fireEvent.submit(submit.form!);
    await screen.findByText(/Successfully created 2 split transactions/);
    expect(payments).toEqual([12]);
  });

  it('renders SharedSubscriptionsSection alongside Buoni Pasto splitter and submits meal vouchers', async () => {
    const assetAccounts: FireflyAssetAccount[] = [
      {
        id: 10,
        name: 'Ticket Restaurant',
        current_balance: '51.60',
        active: true,
        asset_type: 'meal_voucher',
        is_exact_multiple: true,
        balance_discrepancy: 0,
      },
      {
        id: 11,
        name: 'Revolut',
        current_balance: '800.00',
        active: true,
        asset_type: 'bank_account',
        is_exact_multiple: false,
        balance_discrepancy: 0,
      },
    ];

    const calls: { url: string; method: string; body: unknown }[] = [];
    spyOn(globalThis, 'fetch').mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        calls.push({ url, method, body });

        if (url === '/api/v1/firefly/asset-accounts') return jsonResponse(assetAccounts);
        if (url === '/api/v1/shared-subscriptions') return jsonResponse([]);
        if (url === '/api/v1/people') return jsonResponse([]);
        if (url === '/api/v1/firefly/bills') return jsonResponse([]);
        if (url === '/api/v1/firefly/categories') return jsonResponse([]);
        if (url === '/api/v1/firefly/tags') return jsonResponse([]);
        if (url.startsWith('/api/v1/firefly/expense-accounts/search')) {
          return jsonResponse([{ id: 301, name: 'Esselunga' }]);
        }
        if (url === '/api/v1/workflows/meal-voucher-split') {
          return jsonResponse({ ticket_amount: 5.16, card_remainder: 9.84 }, 201);
        }
        return jsonResponse({ detail: `Unhandled ${method} ${url}` }, 404);
      }
    );

    render(
      <AppQueryProvider client={createTestQueryClient()} disablePersistence>
        <WorkflowsPage />
      </AppQueryProvider>
    );

    expect(
      await screen.findByRole('heading', { name: 'Shared Subscriptions' })
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Buoni Pasto / Split Payment Wizard' })
    ).toBeTruthy();

    // Wait for asset accounts dropdown options to populate Ticket/Card selects
    await screen.findAllByRole('option', { name: 'Ticket Restaurant' });

    const storeInput = screen.getByPlaceholderText('Search store / expense account...');
    fireEvent.change(storeInput, { target: { value: 'Esselunga' } });
    const listbox = await screen.findByRole('listbox', { name: 'Store suggestions' });
    const esselungaOption = listbox.querySelector('[role="option"]') as HTMLElement;
    fireEvent.mouseDown(esselungaOption);

    const submitBtn = screen.getByRole('button', {
      name: 'Create Both Transactions in Firefly',
    }) as HTMLButtonElement;
    for (const label of ['Total Cart Amount (€)', 'Voucher Value (€)']) {
      const field = screen.getByLabelText<HTMLInputElement>(label);
      const original = field.value;
      fireEvent.change(field, { target: { value: '5,125' } });
      expect(submitBtn.disabled).toBe(true);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      fireEvent.change(field, { target: { value: original } });
    }
    expect(submitBtn.disabled).toBe(false);
    fireEvent.submit(submitBtn.closest('form') as HTMLFormElement);

    await waitFor(() => {
      const voucherPost = calls.find((c) => c.url === '/api/v1/workflows/meal-voucher-split');
      expect(voucherPost).toBeTruthy();
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Successfully created 2 split transactions in Firefly!/i)
      ).toBeTruthy();
    });

    const voucherPost = calls.find((c) => c.url === '/api/v1/workflows/meal-voucher-split');
    expect((voucherPost?.body as { destination_account_id: number }).destination_account_id).toBe(
      301
    );
  });
});

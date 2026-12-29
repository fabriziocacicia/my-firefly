import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { AppQueryProvider, createTestQueryClient } from '../lib/queryClient';
import type {
  FireflyAssetAccount,
  Product,
  ProductPriceSummary,
} from '../types';
import { AlVoloPage } from './AlVoloPage';

const PRODUCTS: Product[] = [
  {
    id: 1,
    name: 'Caffè Espresso',
    brand: { id: 10, name: 'Lavazza', is_private_label: false },
    sale_mode: 'packaged',
    pack_count: 1,
    unit_size: 250,
    default_unit: 'g',
    package_size: 250,
    firefly_category_name: 'Groceries',
    tags: [{ id: 1, name: 'Colazione', group: 'meal', color: '#000' }],
    aliases: [
      {
        id: 101,
        product_id: 1,
        raw_description: 'MISCELA ORO BAR',
        normalized_description: 'miscela oro bar',
        created_at: '2026-01-01T00:00:00Z',
      },
    ],
  },
  {
    id: 2,
    name: 'Pasta Fusilli',
    brand: { id: 11, name: 'Barilla', is_private_label: false },
    sale_mode: 'packaged',
    pack_count: 1,
    unit_size: 500,
    default_unit: 'g',
    package_size: 500,
    firefly_category_name: 'Pantry',
    tags: [],
  },
];

const SUMMARIES: ProductPriceSummary[] = [
  {
    product_id: 1,
    record_count: 3,
    latest_recorded_date: '2026-04-10',
    latest_paid_price: 2.99,
    latest_normalized_unit_price: 11.96,
    normalized_unit_label: '€/kg',
    analysis: {
      current_price: 2.99,
      regular_price: 4.5,
      discount_pct: 33.6,
      all_time_low: 2.99,
      baseline_regular_price: 4.5,
      deal_rating: 'ALL_TIME_LOW',
      normalized_current_price: 11.96,
      normalized_all_time_low: 11.96,
      normalized_baseline_regular_price: 18.0,
    },
  },
  {
    product_id: 2,
    record_count: 2,
    latest_recorded_date: '2026-04-05',
    latest_paid_price: 1.5,
    latest_normalized_unit_price: 3.0,
    normalized_unit_label: '€/kg',
    analysis: {
      current_price: 1.5,
      regular_price: 1.5,
      discount_pct: 0,
      all_time_low: 1.2,
      baseline_regular_price: 1.5,
      deal_rating: 'REGULAR',
      normalized_current_price: 3.0,
      normalized_all_time_low: 2.4,
      normalized_baseline_regular_price: 3.0,
    },
  },
];

const ASSETS: FireflyAssetAccount[] = [
  {
    id: 10,
    name: 'Ticket Restaurant',
    current_balance: '36.12',
    active: true,
    asset_type: 'meal_voucher',
    voucher_unit_value: 5.16,
    usable_vouchers: 7,
    is_exact_multiple: true,
    balance_discrepancy: 0,
  },
  {
    id: 11,
    name: 'Revolut',
    current_balance: '400.00',
    active: true,
    asset_type: 'bank_account',
    is_exact_multiple: false,
    balance_discrepancy: 0,
  },
];

afterEach(() => {
  cleanup();
  const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
  maybeSpy.mockRestore?.();
});

function renderAlVolo(
  extraHandler?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined
) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ url, method, body });

    const override = extraHandler?.(url, init);
    if (override) return override;

    if (url.startsWith('/api/v1/products/')) return Response.json(PRODUCTS);
    if (url === '/api/v1/prices/summary') return Response.json(SUMMARIES);
    if (url === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
    if (url.startsWith('/api/v1/firefly/expense-accounts/search')) {
      return Response.json([{ id: 301, name: 'Esselunga' }]);
    }
    if (url === '/api/v1/prices/' && method === 'POST') {
      return Response.json({ id: 99 }, { status: 201 });
    }
    if (url.startsWith('/api/v1/prices/history/')) {
      return Response.json({
        product_id: 1,
        product_name: 'Caffè Espresso',
        brand: 'Lavazza',
        default_unit: 'g',
        analysis: SUMMARIES[0].analysis,
        records: [],
        refund_merge_groups: [],
      });
    }
    if (url === '/api/v1/workflows/meal-voucher-split' && method === 'POST') {
      return Response.json({ ticket_amount: 10.32, card_remainder: 4.68 }, { status: 201 });
    }
    return Response.json({});
  });

  const client = createTestQueryClient();
  render(
    <AppQueryProvider client={client} disablePersistence>
      <AlVoloPage />
    </AppQueryProvider>
  );
  return { calls, client };
}

describe('AlVoloPage', () => {
  it('renders cached prices, deal scores, instant local search, and Deals only filter', async () => {
    renderAlVolo();

    expect(await screen.findByText('Caffè Espresso')).toBeTruthy();
    expect(screen.getByText('Pasta Fusilli')).toBeTruthy();
    expect(screen.getByText('All-Time Low')).toBeTruthy();
    expect(screen.getByText('€11.96/kg')).toBeTruthy();
    expect(screen.getByText('7 usable · €36.12')).toBeTruthy();

    // Never renders monthly subscriptions on /al-volo
    expect(screen.queryByRole('heading', { name: 'Shared Subscriptions' })).toBeNull();

    const search = screen.getByRole('searchbox', { name: 'Search products' });
    fireEvent.change(search, { target: { value: 'caffe oro' } });
    expect(screen.getByText('Caffè Espresso')).toBeTruthy();
    expect(screen.queryByText('Pasta Fusilli')).toBeNull();

    // Compact voucher card hides while searching unless pinned open
    expect(
      screen.queryByRole('heading', { name: 'Buoni Pasto / Split Payment Wizard' })
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Buoni Pasto/i }));
    expect(
      screen.getByRole('heading', { name: 'Buoni Pasto / Split Payment Wizard' })
    ).toBeTruthy();

    // Clear search and test Deals only
    fireEvent.click(screen.getByRole('button', { name: 'Clear product search' }));
    expect(screen.getByText('Pasta Fusilli')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deals only' }));
    expect(screen.getByText('Caffè Espresso')).toBeTruthy();
    expect(screen.queryByText('Pasta Fusilli')).toBeNull();
  });

  it('logs a price via LogPriceDrawer, protects nested StoreCombobox Escape, locks while saving, and reuses last store', async () => {
    let resolveSave!: (res: Response) => void;
    const { calls } = renderAlVolo((url, init) => {
      if (url === '/api/v1/prices/' && (init?.method ?? 'GET') === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveSave = resolve;
        });
      }
      return undefined;
    });

    await screen.findByText('Caffè Espresso');
    const logButtons = screen.getAllByRole('button', { name: '+ Log Price' });
    fireEvent.click(logButtons[0]);

    const drawer = await screen.findByRole('dialog');
    const storeInput = within(drawer).getByPlaceholderText('Search store / expense account...');
    storeInput.focus();
    fireEvent.change(storeInput, { target: { value: 'Esselunga' } });
    await within(drawer).findByRole('listbox', { name: 'Store suggestions' });

    // First Escape closes only the StoreCombobox suggestions; Drawer stays open.
    fireEvent.keyDown(storeInput, { key: 'Escape' });
    expect(within(drawer).queryByRole('listbox', { name: 'Store suggestions' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Select store and enter price
    storeInput.focus();
    fireEvent.change(storeInput, { target: { value: 'Esselunga' } });
    fireEvent.mouseDown(await within(drawer).findByRole('option', { name: /Esselunga/ }));
    fireEvent.change(within(drawer).getByLabelText('Price Paid (€)'), {
      target: { value: '2.79' },
    });

    const saveBtn = within(drawer).getByRole<HTMLButtonElement>('button', { name: 'Save Price' });
    fireEvent.submit(saveBtn.form!);

    // While saving, Escape cannot dismiss the drawer.
    await within(drawer).findByRole('button', { name: 'Saving...' });
    fireEvent.keyDown(drawer, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeTruthy();

    resolveSave(Response.json({ id: 99 }, { status: 201 }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const post = calls.find((c) => c.url === '/api/v1/prices/' && c.method === 'POST');
    expect(post?.body).toMatchObject({
      product_id: 1,
      firefly_account_id: 301,
      paid_price: 2.79,
      quantity: 1,
      unit: 'g',
    });

    // Reopen drawer on the second product: lastUsedStore is prefilled
    fireEvent.click(screen.getAllByRole('button', { name: '+ Log Price' })[1]);
    const nextDrawer = await screen.findByRole('dialog');
    expect(
      (within(nextDrawer).getByPlaceholderText('Search store / expense account...') as HTMLInputElement).value
    ).toBe('Esselunga');
  });

  it('lazy-loads PriceHistoryModal on History click and submits compact meal-voucher split', async () => {
    const { calls } = renderAlVolo();
    await screen.findByText('Caffè Espresso');

    fireEvent.click(screen.getAllByRole('button', { name: 'History' })[0]);
    const historyDialog = await screen.findByRole('dialog');
    expect(within(historyDialog).getByText('Caffè Espresso')).toBeTruthy();
    fireEvent.click(within(historyDialog).getByRole('button', { name: 'Close modal' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Expand compact meal-voucher post section, click Max, pick store, submit
    fireEvent.click(screen.getByRole('button', { name: 'Max (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post split to Firefly III' }));
    const storeInput = screen.getByPlaceholderText('Search store / expense account...');
    storeInput.focus();
    fireEvent.change(storeInput, { target: { value: 'Esselunga' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /Esselunga/ }));
    const submitBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Create Both Transactions in Firefly',
    });
    fireEvent.submit(submitBtn.form!);

    await screen.findByText(/Successfully created 2 split transactions in Firefly!/);
    const splitPost = calls.find((c) => c.url === '/api/v1/workflows/meal-voucher-split');
    expect((splitPost?.body as { ticket_count: number }).ticket_count).toBe(2);
  });

  it('renders error alert with Retry button when summaries request fails', async () => {
    renderAlVolo((url) => {
      if (url === '/api/v1/prices/summary') {
        return Response.json({ detail: 'Database locked' }, { status: 500 });
      }
      return undefined;
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Database locked');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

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
  it('renders cached prices, deal scores, instant local search, and Deals only filter without Log Price or inline voucher card', async () => {
    renderAlVolo();

    expect(await screen.findByText('Caffè Espresso')).toBeTruthy();
    expect(screen.getByText('Pasta Fusilli')).toBeTruthy();
    expect(screen.getByText('All-Time Low')).toBeTruthy();
    expect(screen.getByText('€11.96/kg')).toBeTruthy();

    // Header button displays total usable meal vouchers; drawer is closed initially
    const voucherBtn = screen.getByRole('button', { name: /Buoni Pasto/i });
    expect(voucherBtn.textContent).toContain('7');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.queryByRole('heading', { name: /Buoni Pasto/i })
    ).toBeNull();

    // Never renders + Log Price or monthly subscriptions on /al-volo
    expect(screen.queryByRole('button', { name: /Log Price/i })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Shared Subscriptions' })).toBeNull();

    const search = screen.getByRole('searchbox', { name: 'Search products' });
    fireEvent.change(search, { target: { value: 'caffe oro' } });
    expect(screen.getByText('Caffè Espresso')).toBeTruthy();
    expect(screen.queryByText('Pasta Fusilli')).toBeNull();

    // Clear search and test Deals only
    fireEvent.click(screen.getByRole('button', { name: 'Clear product search' }));
    expect(screen.getByText('Pasta Fusilli')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deals only' }));
    expect(screen.getByText('Caffè Espresso')).toBeTruthy();
    expect(screen.queryByText('Pasta Fusilli')).toBeNull();
  });

  it('opens MealVoucherDrawer calculator, handles Italian comma decimals, computes Max split, and omits Firefly posting', async () => {
    const { calls } = renderAlVolo();

    await screen.findByText('Caffè Espresso');
    fireEvent.click(screen.getByRole('button', { name: /Buoni Pasto/i }));

    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('Buoni Pasto Calculator')).toBeTruthy();
    expect(within(drawer).getByText('7 usable · €36.12')).toBeTruthy();

    // No Firefly posting controls inside the read-only checkout calculator
    expect(within(drawer).queryByRole('button', { name: /Post split to Firefly III/i })).toBeNull();
    expect(
      within(drawer).queryByRole('button', { name: /Create Both Transactions in Firefly/i })
    ).toBeNull();
    expect(within(drawer).queryByPlaceholderText('Search store / expense account...')).toBeNull();

    const totalInput = within(drawer).getByLabelText<HTMLInputElement>('Total Cart Amount (€)');
    fireEvent.change(totalInput, { target: { value: '23,' } });
    expect(totalInput.value).toBe('23,');
    expect(within(drawer).getByText('€23.00')).toBeTruthy();

    fireEvent.change(totalInput, { target: { value: '23,80' } });
    const valueInput = within(drawer).getByLabelText<HTMLInputElement>('Voucher Value (€)');
    fireEvent.change(valueInput, { target: { value: '5,20' } });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Max (4)' }));
    expect(within(drawer).getByText('€20.80')).toBeTruthy();
    expect(within(drawer).getByText('€3.00')).toBeTruthy();
    expect(within(drawer).getByText('€23.80')).toBeTruthy();

    // Negative ticket count clamps voucher amount to €0.00 and flags invalid state
    const countInput = within(drawer).getByLabelText<HTMLInputElement>('Ticket Count');
    fireEvent.change(countInput, { target: { value: '-2' } });
    expect(countInput.getAttribute('aria-invalid')).toBe('true');
    expect(within(drawer).getByText('€0.00')).toBeTruthy();
    expect(within(drawer).getAllByText('€23.80').length).toBe(2);

    expect(calls.some((c) => c.url === '/api/v1/workflows/meal-voucher-split')).toBe(false);

    fireEvent.click(within(drawer).getByRole('button', { name: 'Close meal voucher drawer' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('shows loading placeholder instead of "No price yet" while summaries are pending', async () => {
    let resolveSummaries!: (res: Response) => void;
    spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/v1/products/')) return Response.json(PRODUCTS);
      if (url === '/api/v1/prices/summary') {
        return new Promise<Response>((resolve) => {
          resolveSummaries = resolve;
        });
      }
      if (url === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      return Response.json({});
    });

    const client = createTestQueryClient();
    render(
      <AppQueryProvider client={client} disablePersistence>
        <AlVoloPage />
      </AppQueryProvider>
    );

    expect(await screen.findByText('Caffè Espresso')).toBeTruthy();
    expect(screen.getAllByRole('status', { name: 'Loading price' }).length).toBe(2);
    expect(screen.queryByText('No price yet')).toBeNull();

    resolveSummaries(Response.json(SUMMARIES));
    expect(await screen.findByText('€2.99')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading price' })).toBeNull();
  });

  it('lazy-loads PriceHistoryModal on History click', async () => {
    renderAlVolo();
    await screen.findByText('Caffè Espresso');

    fireEvent.click(screen.getByRole('button', { name: 'History for Caffè Espresso' }));
    const historyDialog = await screen.findByRole('dialog');
    expect(within(historyDialog).getByText('Caffè Espresso')).toBeTruthy();
    fireEvent.click(within(historyDialog).getByRole('button', { name: 'Close modal' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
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

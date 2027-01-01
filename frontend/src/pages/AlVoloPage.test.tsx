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
    expect(within(drawer).getByText('Ticket Restaurant')).toBeTruthy();
    expect(within(drawer).queryByRole('combobox')).toBeNull();
    expect(within(drawer).getByLabelText<HTMLInputElement>('Voucher Value (€)').readOnly).toBe(true);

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
    fireEvent.click(within(drawer).getByRole('button', { name: 'Generic vouchers' }));
    const valueInput = within(drawer).getByLabelText<HTMLInputElement>('Voucher Value (€)');
    expect(valueInput.readOnly).toBe(false);
    fireEvent.change(valueInput, { target: { value: '5,125' } });
    expect(valueInput.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(valueInput, { target: { value: '5,20' } });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Max (4)' }));
    expect(within(drawer).getByText('€20.80')).toBeTruthy();
    expect(within(drawer).getByText('€3.00')).toBeTruthy();
    expect(within(drawer).getByText('€23.80')).toBeTruthy();

    const available = within(drawer).getByLabelText('Available vouchers (optional)');
    fireEvent.change(available, { target: { value: '2' } });
    expect(within(drawer).getByRole('button', { name: 'Max (2)' })).toBeTruthy();
    expect(within(drawer).getByText('€13.40')).toBeTruthy();
    fireEvent.change(available, { target: { value: '0' } });
    expect(within(drawer).getByRole('button', { name: 'Max (0)' })).toBeTruthy();
    fireEvent.change(available, { target: { value: '' } });
    expect(within(drawer).getByRole('button', { name: 'Max (4)' })).toBeTruthy();

    // Negative ticket count clamps voucher amount to €0.00 and flags invalid state
    const countInput = within(drawer).getByLabelText<HTMLInputElement>('Ticket Count');
    fireEvent.change(countInput, { target: { value: '-2' } });
    expect(countInput.getAttribute('aria-invalid')).toBe('true');
    expect(within(drawer).getByText('€0.00')).toBeTruthy();
    expect(within(drawer).getAllByText('€23.80').length).toBe(2);

    expect(calls.every((c) => c.method === 'GET')).toBe(true);

    fireEvent.click(within(drawer).getByRole('button', { name: 'Close meal voucher drawer' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('selects the preferred voucher account and respects a switch to zero balance', async () => {
    renderAlVolo((url) => url.endsWith('/asset-accounts') ? Response.json([
      { ...ASSETS[0], current_balance: '0.00', usable_vouchers: 0 },
      ASSETS[1],
      { ...ASSETS[0], id: 12, name: 'Lunch', voucher_unit_value: 5, current_balance: '20.00',
        usable_vouchers: 4, is_preferred_voucher: true },
    ]) : undefined);
    fireEvent.click(await screen.findByRole('button', { name: /Buoni Pasto 4/ }));
    const drawer = within(await screen.findByRole('dialog'));
    const select = drawer.getByRole('combobox', { name: 'Voucher Account' });
    expect(select.textContent).toContain('Lunch');
    fireEvent.change(drawer.getByLabelText('Total Cart Amount (€)'), { target: { value: '41' } });
    fireEvent.change(drawer.getByLabelText('Ticket Count'), { target: { value: '6' } });
    expect(drawer.getByText('€21.00', { selector: 'strong' })).toBeTruthy();
    expect(drawer.getByRole('alert').textContent).toContain('Only 4 available');
    fireEvent.change(drawer.getByLabelText('Total Cart Amount (€)'), { target: { value: '15' } });
    fireEvent.click(drawer.getByRole('button', { name: 'Max (3)' }));
    fireEvent.click(drawer.getByRole('button', { name: 'My vouchers' }));
    expect(drawer.getByLabelText<HTMLInputElement>('Ticket Count').value).toBe('3');
    fireEvent.click(select);
    const option = await screen.findByRole('option', { name: /Ticket Restaurant/ });
    expect(screen.queryByRole('option', { name: /Revolut/ })).toBeNull();
    fireEvent.mouseDown(option);
    expect(drawer.getByRole('button', { name: 'Max (0)' })).toBeTruthy();
    expect(drawer.getByText('€0.00', { selector: 'strong' })).toBeTruthy();
    expect(drawer.getByText('€15.00', { selector: 'strong' })).toBeTruthy();
    expect(drawer.getByLabelText<HTMLInputElement>('Voucher Value (€)').value).toBe('5.16');
  });

  it('opens in generic mode without voucher accounts and caps per-purchase vouchers at 8', async () => {
    renderAlVolo(url => url.endsWith('/asset-accounts') ? Response.json([ASSETS[1]]) : undefined);
    await screen.findByText('Caffè Espresso');
    fireEvent.click(screen.getByRole('button', { name: /Buoni Pasto/ }));
    const drawer = within(await screen.findByRole('dialog'));
    expect(drawer.queryByRole('combobox')).toBeNull();
    expect(drawer.getByLabelText('Available vouchers (optional)')).toBeTruthy();
    fireEvent.change(drawer.getByLabelText('Total Cart Amount (€)'), { target: { value: '516' } });
    expect(drawer.getByRole('button', { name: 'Max (8)' })).toBeTruthy();

    fireEvent.change(drawer.getByLabelText('Available vouchers (optional)'), { target: { value: '15' } });
    expect(drawer.getByText('Available: €77.40')).toBeTruthy();
    expect(drawer.getByRole('button', { name: 'Max (8)' })).toBeTruthy();

    const countInput = drawer.getByLabelText<HTMLInputElement>('Ticket Count');
    fireEvent.change(countInput, { target: { value: '10' } });
    expect(countInput.getAttribute('aria-invalid')).toBe('true');
    expect(drawer.getByRole('alert').textContent).toContain(
      'Maximum 8 vouchers per purchase. Preview limited to 8.'
    );
    expect(drawer.getByText('€41.28', { selector: 'strong' })).toBeTruthy();
    expect(drawer.getByText('€474.72', { selector: 'strong' })).toBeTruthy();
  });

  it('caps My vouchers at 8 per purchase while keeping owned balance uncapped', async () => {
    renderAlVolo(url => url.endsWith('/asset-accounts') ? Response.json([
      { ...ASSETS[0], current_balance: '61.92', usable_vouchers: 12 },
      ASSETS[1],
    ]) : undefined);
    const voucherBtn = await screen.findByRole('button', { name: /Buoni Pasto 12/ });
    expect(voucherBtn.textContent).toContain('12');
    fireEvent.click(voucherBtn);
    const drawer = within(await screen.findByRole('dialog'));
    expect(drawer.getByText('12 usable · €61.92')).toBeTruthy();
    fireEvent.change(drawer.getByLabelText('Total Cart Amount (€)'), { target: { value: '100' } });
    expect(drawer.getByRole('button', { name: 'Max (8)' })).toBeTruthy();

    const countInput = drawer.getByLabelText<HTMLInputElement>('Ticket Count');
    fireEvent.change(countInput, { target: { value: '9' } });
    expect(countInput.getAttribute('aria-invalid')).toBe('true');
    expect(drawer.getByRole('alert').textContent).toContain(
      'Maximum 8 vouchers per purchase. Preview limited to 8.'
    );
    expect(drawer.getByText('€41.28', { selector: 'strong' })).toBeTruthy();
    expect(drawer.getByText('€58.72', { selector: 'strong' })).toBeTruthy();
  });

  it('offers generic calculation and retry when only balances fail', async () => {
    let offline = true;
    renderAlVolo(url => url.endsWith('/asset-accounts') && offline
      ? Response.json({ detail: 'offline' }, { status: 502 }) : undefined);
    await screen.findByText('€2.99');
    fireEvent.click(screen.getByRole('button', { name: /Buoni Pasto/ }));
    const drawer = within(await screen.findByRole('dialog'));
    expect((await drawer.findByRole('alert')).textContent).toContain('offline');
    fireEvent.change(drawer.getByLabelText('Voucher Value (€)'), { target: { value: '8' } });
    offline = false;
    fireEvent.click(drawer.getByRole('button', { name: 'Retry' }));
    const myVouchers = await drawer.findByRole('button', { name: 'My vouchers' });
    expect(drawer.getByLabelText<HTMLInputElement>('Voucher Value (€)').value).toBe('8');
    fireEvent.click(myVouchers);
    expect(drawer.getByLabelText<HTMLInputElement>('Voucher Value (€)').value).toBe('5.16');
    expect(drawer.queryByRole('alert')).toBeNull();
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

  it('does not present a catalog request failure as an empty catalog', async () => {
    renderAlVolo(url => url.startsWith('/api/v1/products/')
      ? Response.json({ detail: 'Catalog offline' }, { status: 502 }) : undefined);
    expect((await screen.findByRole('alert')).textContent).toContain('Catalog offline');
    expect(screen.queryByText('No catalog products yet.')).toBeNull();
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
    expect(screen.queryByText('No price yet')).toBeNull();
    expect(screen.getAllByText('Price unavailable')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Deals only' }));
    expect(screen.queryByText('No matching products are currently on deal.')).toBeNull();
  });
});

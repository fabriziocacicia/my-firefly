import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppShell } from '../shell/AppShell';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
import { MusicOrdersPage } from '../../pages/MusicOrdersPage';
import type { FireflyAssetAccount, MusicStoreInfo } from '../../types';

const STORES: MusicStoreInfo[] = [
  {
    id: 6291815,
    name: 'Qobuz',
    provider: 'qobuz',
    supports_bulk_import: false,
    import_hint: 'Track-by-track manual entry. Use the form below to add tracks and split or set each track EUR price.',
  },
  {
    id: 6291813,
    name: 'Bandcamp',
    provider: 'bandcamp',
    supports_bulk_import: false,
    import_hint: 'Track-by-track manual entry for Bandcamp.',
  },
];

const ASSETS: FireflyAssetAccount[] = [
  {
    id: 217,
    name: 'Trade Republic',
    current_balance: '500.00',
    active: true,
    asset_type: 'bank_account',
    is_exact_multiple: true,
    balance_discrepancy: 0,
  },
  {
    id: 218,
    name: 'Revolut',
    current_balance: '200.00',
    active: true,
    asset_type: 'digital_credit',
    is_exact_multiple: true,
    balance_discrepancy: 0,
  },
];

function renderMusicOrdersPage(onNavigateToAccounts?: () => void) {
  const client = createTestQueryClient();
  render(
    <AppQueryProvider client={client} disablePersistence>
      <MusicOrdersPage onNavigateToAccounts={onNavigateToAccounts} />
    </AppQueryProvider>
  );
  return client;
}

afterEach(() => {
  cleanup();
  if ((globalThis.fetch as unknown as { mockRestore?: () => void }).mockRestore) {
    (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
  }
});

describe('AppShell Music Orders tab', () => {
  it('renders Music Orders button and switches tab on click', async () => {
    spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ connected: true, version: '6.2.0', url: 'http://localhost' })
    );
    let selected = '';
    render(
      <AppShell
        activeTab="workbench"
        onTabChange={(tab) => {
          selected = tab;
        }}
      />
    );
    const btn = await screen.findByRole('button', { name: /music orders/i });
    fireEvent.click(btn);
    expect(selected).toBe('music-orders');
  });
});

describe('MusicOrdersPage unified manual form', () => {
  it('keeps a chosen account on refresh and requires a new choice if it disappears', async () => {
    let accounts = ASSETS;
    spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (String(url) === '/api/v1/music-orders/stores') return Response.json(STORES);
      if (String(url) === '/api/v1/firefly/asset-accounts') return Response.json(accounts);
      throw new Error(`Unexpected GET ${url}`);
    });
    const client = renderMusicOrdersPage();
    const source = await screen.findByLabelText<HTMLSelectElement>(/source asset account/i);
    await waitFor(() => expect(source.value).toBe('217'));
    fireEvent.change(source, { target: { value: '218' } });

    const refresh = () => act(() => client.invalidateQueries({ queryKey: queryKeys.assetAccounts.all }));
    accounts = [ASSETS[0], { ...ASSETS[1], name: 'Updated card' }];
    await refresh();
    await screen.findByRole('option', { name: 'Updated card' });
    expect(source.value).toBe('218');

    accounts = [ASSETS[0]];
    await refresh();
    await waitFor(() => expect(source.value).toBe(''));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /create transaction in firefly/i }).disabled).toBe(true);
  });

  it('shows empty state linking to Accounts & Chains when no music stores exist', async () => {
    spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/v1/music-orders/stores') return Response.json([]);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      throw new Error(`Unexpected GET ${path}`);
    });

    let navigated = false;
    renderMusicOrdersPage(() => { navigated = true; });

    expect(await screen.findByText(/no music stores configured/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /go to accounts & chains/i }));
    expect(navigated).toBe(true);
  });

  it('submits a single-track order with null group_title and defaults "Acquisto tracce" for multi-track', async () => {
    const posts: Array<{ path: string; body: any }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      if (path === '/api/v1/music-orders/stores') return Response.json(STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      if (path === '/api/v1/music-orders' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        posts.push({ path, body });
        return Response.json(
          {
            id: posts.length,
            firefly_transaction_id: 9000 + posts.length,
            store_account_id: body.store_account_id,
            store_name: 'Qobuz',
            store_provider: 'qobuz',
            source_account_id: body.source_account_id,
            source_account_name: 'Trade Republic',
            purchase_date: body.purchase_date,
            purchase_time: body.purchase_time ?? null,
            group_title: body.group_title ?? null,
            total_cents: body.tracks.reduce((acc: number, t: any) => acc + t.amount_cents, 0),
            external_order_id: body.external_order_id ?? null,
            origin: 'companion',
            is_excluded: false,
            notes: null,
            created_at: '2026-12-13T20:00:00Z',
            updated_at: '2026-12-13T20:00:00Z',
            tracks: body.tracks.map((t: any, idx: number) => ({
              id: idx + 1,
              position: idx,
              ...t,
            })),
          },
          { status: 201 }
        );
      }
      throw new Error(`Unexpected ${method} ${path}`);
    });

    renderMusicOrdersPage();

    // Hint is rendered for Qobuz
    expect(await screen.findByText(/track-by-track manual entry/i)).toBeTruthy();
    await screen.findByDisplayValue('Trade Republic');

    // 1. Single track submit -> group_title is null
    const trackInput = screen.getByPlaceholderText(/artist - track title/i) as HTMLInputElement;
    const priceInputs = screen.getAllByLabelText(/price \(€\)/i) as HTMLInputElement[];
    fireEvent.change(trackInput, { target: { value: 'Artist - Song' } });
    fireEvent.change(priceInputs[0], { target: { value: '2.44' } });

    fireEvent.click(screen.getByRole('button', { name: /create transaction in firefly/i }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body.group_title).toBeNull();
    expect(posts[0].body.tracks).toEqual([
      {
        track_name: 'Artist - Song',
        artist: 'Artist',
        title: 'Song',
        audio_format: null,
        item_kind: 'track',
        amount_cents: 244,
      },
    ]);

    // 2. Add a 2nd track -> Group Title defaults to "Acquisto tracce", split €3.01 equally
    fireEvent.click(screen.getByRole('button', { name: /add track/i }));
    const groupTitleInput = screen.getByLabelText(/group title/i) as HTMLInputElement;
    expect(groupTitleInput.value).toBe('Acquisto tracce');

    const trackInputs = screen.getAllByPlaceholderText(/artist - track title/i) as HTMLInputElement[];
    fireEvent.change(trackInputs[0], { target: { value: 'Track One' } });
    fireEvent.change(trackInputs[1], { target: { value: 'Track Two' } });

    fireEvent.change(screen.getByLabelText(/distribute total/i), { target: { value: '3.01' } });
    fireEvent.click(screen.getByRole('button', { name: /split equally/i }));

    const updatedPrices = screen.getAllByLabelText(/price \(€\)/i) as HTMLInputElement[];
    expect(updatedPrices.map((i) => i.value)).toEqual(['1.51', '1.50']);

    fireEvent.click(screen.getByRole('button', { name: /create transaction in firefly/i }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1].body.group_title).toBe('Acquisto tracce');
    expect(posts[1].body.tracks.map((t: any) => t.amount_cents)).toEqual([151, 150]);
  });

  it('rejects proportional split when a track has a blank price and prefers non-voucher default asset', async () => {
    const voucherFirstAssets: FireflyAssetAccount[] = [
      {
        id: 99,
        name: 'Ticket Restaurant',
        current_balance: '100.00',
        active: true,
        asset_type: 'meal_voucher',
        is_exact_multiple: true,
        balance_discrepancy: 0,
      },
      ...ASSETS,
    ];
    spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/v1/music-orders/stores') return Response.json(STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(voucherFirstAssets);
      throw new Error(`Unexpected GET ${path}`);
    });

    renderMusicOrdersPage();
    const sourceSelect = (await screen.findByLabelText(/source asset account/i)) as HTMLSelectElement;
    await waitFor(() => expect(sourceSelect.value).toBe('217'));

    fireEvent.click(screen.getByRole('button', { name: /add track/i }));
    const priceInputs = screen.getAllByLabelText(/price \(€\)/i) as HTMLInputElement[];
    fireEvent.change(priceInputs[0], { target: { value: '1.50' } });

    fireEvent.change(screen.getByLabelText(/distribute total/i), { target: { value: '5.00' } });
    fireEvent.click(screen.getByRole('button', { name: /split proportionally/i }));

    expect(
      await screen.findByText(/enter a positive price on every track before splitting proportionally/i)
    ).toBeTruthy();
    expect(priceInputs[1].value).toBe('');
  });
});

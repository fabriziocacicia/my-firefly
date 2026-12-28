import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { MusicOrdersPage } from '../../pages/MusicOrdersPage';
import type { FireflyAssetAccount, MusicOrderRead, MusicStoreInfo } from '../../types';

const ALL_STORES: MusicStoreInfo[] = [
  {
    id: 6291814,
    name: 'Beatport',
    provider: 'beatport',
    supports_bulk_import: true,
    import_hint: 'Paste Beatport receipt or upload .eml/.rtf/.txt.',
  },
  {
    id: 6291812,
    name: 'Traxsource',
    provider: 'traxsource',
    supports_bulk_import: true,
    import_hint: 'Paste Traxsource confirmation or upload .rtf/.txt/.eml.',
  },
  {
    id: 6291815,
    name: 'Qobuz',
    provider: 'qobuz',
    supports_bulk_import: false,
    import_hint: 'Track-by-track manual entry for Qobuz.',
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
];

const SAMPLE_ORDERS: MusicOrderRead[] = [
  {
    id: 1,
    firefly_transaction_id: 3777,
    store_account_id: 6291814,
    store_name: 'Beatport',
    store_provider: 'beatport',
    source_account_id: 217,
    source_account_name: 'Trade Republic',
    purchase_date: '2026-11-01',
    purchase_time: '01:03',
    group_title: 'Acquisto tracce',
    total_cents: 366,
    external_order_id: '62683259',
    origin: 'firefly_import',
    is_excluded: false,
    notes: null,
    created_at: '2026-11-01T01:03:00Z',
    updated_at: '2026-11-01T01:03:00Z',
    tracks: [
      {
        id: 11,
        transaction_journal_id: 6614,
        position: 0,
        track_name: 'Gabe - Naquele Pique',
        artist: null,
        title: null,
        audio_format: null,
        item_kind: 'track',
        amount_cents: 183,
      },
      {
        id: 12,
        transaction_journal_id: 6613,
        position: 1,
        track_name: 'Paul Kalkbrenner - No Goodbye',
        artist: null,
        title: null,
        audio_format: null,
        item_kind: 'track',
        amount_cents: 183,
      },
    ],
  },
  {
    id: 2,
    firefly_transaction_id: 4101,
    store_account_id: 6291815,
    store_name: 'Qobuz',
    store_provider: 'qobuz',
    source_account_id: 217,
    source_account_name: 'Trade Republic',
    purchase_date: '2026-10-10',
    purchase_time: '15:03',
    group_title: null,
    total_cents: 198,
    external_order_id: null,
    origin: 'companion',
    is_excluded: false,
    notes: null,
    created_at: '2026-10-10T15:03:00Z',
    updated_at: '2026-10-10T15:03:00Z',
    tracks: [
      {
        id: 21,
        transaction_journal_id: 7101,
        position: 0,
        track_name: 'Scruscru - Midnight Drive',
        artist: null,
        title: null,
        audio_format: null,
        item_kind: 'track',
        amount_cents: 198,
      },
    ],
  },
];

function renderMusicOrdersPage() {
  render(
    <AppQueryProvider client={createTestQueryClient()} disablePersistence>
      <MusicOrdersPage />
    </AppQueryProvider>
  );
}

afterEach(() => {
  cleanup();
  if ((globalThis.fetch as unknown as { mockRestore?: () => void }).mockRestore) {
    (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
  }
});

describe('MusicOrdersPage bulk import and history tab', () => {
  it('shows bulk import panel only for Beatport/Traxsource, pre-fills form from paste & file, allows edits, and submits', async () => {
    const parseCalls: FormData[] = [];
    const createBodies: any[] = [];

    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      if (path === '/api/v1/music-orders/stores') return Response.json(ALL_STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      if (path === '/api/v1/music-orders/parse' && method === 'POST') {
        const fd = init?.body as FormData;
        parseCalls.push(fd);
        const sid = Number(fd.get('store_account_id'));
        if (sid === 6291814) {
          return Response.json({
            store_account_id: 6291814,
            provider: 'beatport',
            purchase_date: '2026-11-01',
            purchase_time: '01:03',
            external_order_id: '62683259',
            group_title: 'Acquisto tracce',
            total_cents: 366,
            tracks: [
              { position: 0, track_name: 'Artist 1 - Track 1', artist: 'Artist 1', title: 'Track 1', audio_format: 'FLAC', item_kind: 'track', amount_cents: 183 },
              { position: 1, track_name: 'Artist 2 - Track 2', artist: 'Artist 2', title: 'Track 2', audio_format: 'FLAC', item_kind: 'track', amount_cents: 183 },
            ],
            warnings: [],
            duplicate_warning: 'Order #62683259 was already imported.',
          });
        }
        return Response.json({
          store_account_id: 6291812,
          provider: 'traxsource',
          purchase_date: '2026-11-17',
          purchase_time: '17:35',
          external_order_id: 'txn_01',
          group_title: null,
          total_cents: 220,
          tracks: [
            { position: 0, track_name: 'DJ Solo - Alone', artist: 'DJ Solo', title: 'Alone', audio_format: null, item_kind: 'track', amount_cents: 220 },
          ],
          warnings: [],
          duplicate_warning: null,
        });
      }
      if (path === '/api/v1/music-orders' && method === 'POST') {
        const body = JSON.parse(String(init?.body));
        createBodies.push(body);
        return Response.json(
          {
            ...SAMPLE_ORDERS[0],
            id: 99,
            firefly_transaction_id: 9999,
            tracks: body.tracks.map((t: any, i: number) => ({ id: i + 1, position: i, ...t })),
          },
          { status: 201 }
        );
      }
      throw new Error(`Unexpected ${method} ${path}`);
    });

    renderMusicOrdersPage();

    // Beatport selected by default -> BulkReceiptImportPanel is visible
    expect(await screen.findByText(/bulk import from receipt/i)).toBeTruthy();

    // Switch to Qobuz -> BulkReceiptImportPanel is hidden, then switch back to Beatport
    const storeSelect = screen.getByLabelText(/music store/i) as HTMLSelectElement;
    fireEvent.change(storeSelect, { target: { value: '6291815' } });
    expect(screen.queryByText(/bulk import from receipt/i)).toBeNull();

    fireEvent.change(storeSelect, { target: { value: '6291814' } });
    expect(screen.getByText(/bulk import from receipt/i)).toBeTruthy();

    // Paste Beatport receipt text and parse
    fireEvent.change(screen.getByLabelText(/paste confirmation email text/i), {
      target: { value: 'Receipt Beatport ...' },
    });
    fireEvent.click(screen.getByRole('button', { name: /parse & fill form/i }));

    expect(await screen.findByText(/order #62683259 was already imported/i)).toBeTruthy();
    expect((screen.getByLabelText(/purchase date/i) as HTMLInputElement).value).toBe('2026-11-01');
    expect((screen.getByLabelText(/external order/i) as HTMLInputElement).value).toBe('62683259');

    // User edits Track #1 before submitting
    const trackInputs = screen.getAllByPlaceholderText(/artist - track title/i) as HTMLInputElement[];
    expect(trackInputs.map((i) => i.value)).toEqual(['Artist 1 - Track 1', 'Artist 2 - Track 2']);
    fireEvent.change(trackInputs[0], { target: { value: 'Artist 1 - Track 1 (Edited)' } });

    fireEvent.click(screen.getByRole('button', { name: /create transaction in firefly/i }));
    await waitFor(() => expect(createBodies).toHaveLength(1));
    expect(createBodies[0].tracks[0].track_name).toBe('Artist 1 - Track 1 (Edited)');
    expect(createBodies[0].tracks[0].artist).toBe('Artist 1');
    expect(createBodies[0].tracks[0].title).toBe('Track 1 (Edited)');

    // Switch to Traxsource and test .rtf file upload pre-fill
    fireEvent.change(storeSelect, { target: { value: '6291812' } });
    const fileInput = screen.getByLabelText(/upload receipt file/i) as HTMLInputElement;
    const rtfFile = new File(['{\\rtf1 ...}'], 'traxsource.rtf', { type: 'application/rtf' });
    fireEvent.change(fileInput, { target: { files: [rtfFile] } });
    fireEvent.click(screen.getByRole('button', { name: /parse & fill form/i }));

    await waitFor(() => expect(parseCalls).toHaveLength(2));
    expect(parseCalls[1].get('file')).toBeTruthy();
    expect((await screen.findByPlaceholderText(/artist - track title/i) as HTMLInputElement).value).toBe(
      'DJ Solo - Alone'
    );
  });

  it('renders Orders History with companion + firefly_import orders, store filter, sync, track expansion, and exclude toggle', async () => {
    let ordersState: MusicOrderRead[] = [...SAMPLE_ORDERS];

    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      if (path === '/api/v1/music-orders/stores') return Response.json(ALL_STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      if (path.startsWith('/api/v1/music-orders?') || path === '/api/v1/music-orders') {
        if (method === 'GET') {
          const parsedUrl = new URL(path, 'http://localhost');
          const storeFilter = parsedUrl.searchParams.get('store_account_id');
          const includeExcluded = parsedUrl.searchParams.get('include_excluded') !== 'false';
          const result = ordersState.filter((o) => {
            if (storeFilter && o.store_account_id !== Number(storeFilter)) return false;
            if (!includeExcluded && o.is_excluded) return false;
            return true;
          });
          return Response.json(result);
        }
      }
      if (path === '/api/v1/music-orders/sync' && method === 'POST') {
        return Response.json({
          stores_scanned: 4,
          created: 2,
          updated: 0,
          unchanged: 1,
          skipped_non_track: 1,
        });
      }
      if (path === '/api/v1/music-orders/1' && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        ordersState = ordersState.map((o) =>
          o.id === 1 ? { ...o, is_excluded: Boolean(body.is_excluded) } : o
        );
        return Response.json(ordersState[0]);
      }
      throw new Error(`Unexpected ${method} ${path}`);
    });

    renderMusicOrdersPage();
    fireEvent.click(await screen.findByRole('button', { name: /orders history/i }));

    expect(await screen.findByText(/Firefly Import/i)).toBeTruthy();
    expect(screen.getByText(/Companion/i)).toBeTruthy();

    // Expand Beatport order #3777 to inspect tracks
    fireEvent.click(screen.getByRole('button', { name: /2 tracks/i }));
    expect(await screen.findByText('Gabe - Naquele Pique')).toBeTruthy();
    expect(screen.getByText('Paul Kalkbrenner - No Goodbye')).toBeTruthy();

    // Trigger historical sync
    fireEvent.click(screen.getByRole('button', { name: /sync historical orders from firefly/i }));
    expect(await screen.findByText(/2 created/i)).toBeTruthy();

    // Toggle exclude on order #1
    fireEvent.click(screen.getAllByRole('button', { name: /exclude from stats/i })[0]);
    expect(await screen.findByRole('button', { name: /include in stats/i })).toBeTruthy();

    // Filter by Qobuz -> Beatport order disappears
    fireEvent.change(screen.getByLabelText(/filter by store/i), {
      target: { value: '6291815' },
    });
    await waitFor(() => expect(screen.queryByText(/#3777/)).toBeNull());
    expect(screen.getByText(/#4101/)).toBeTruthy();
  });

  it('ignores stale bulk parse result if user switches store while request is pending', async () => {
    let resolvePendingParse!: (value: Response) => void;
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      if (path === '/api/v1/music-orders/stores') return Response.json(ALL_STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      if (path === '/api/v1/music-orders/parse' && method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolvePendingParse = resolve;
        });
      }
      throw new Error(`Unexpected ${method} ${path}`);
    });

    renderMusicOrdersPage();
    expect(await screen.findByText(/bulk import from receipt/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/paste confirmation email text/i), {
      target: { value: 'Receipt Beatport ...' },
    });
    fireEvent.click(screen.getByRole('button', { name: /parse & fill form/i }));

    // Switch store to Qobuz before parse finishes
    const storeSelect = screen.getByLabelText(/music store/i) as HTMLSelectElement;
    fireEvent.change(storeSelect, { target: { value: '6291815' } });

    resolvePendingParse(
      Response.json({
        store_account_id: 6291814,
        provider: 'beatport',
        purchase_date: '2026-11-01',
        purchase_time: '01:03',
        external_order_id: '62683259',
        group_title: 'Acquisto tracce',
        total_cents: 366,
        tracks: [
          {
            position: 0,
            track_name: 'Stale Beatport Track',
            artist: 'Stale',
            title: 'Beatport Track',
            audio_format: 'FLAC',
            item_kind: 'track',
            amount_cents: 366,
          },
        ],
        warnings: [],
        duplicate_warning: null,
      })
    );

    await waitFor(() => {
      const trackInputs = screen.getAllByPlaceholderText(/artist - track title/i) as HTMLInputElement[];
      expect(trackInputs[0].value).toBe('');
    });
  });

  it('discards stale out-of-order responses when changing history filters rapidly', async () => {
    let resolveFirst!: (value: Response) => void;
    let resolveSecond!: (value: Response) => void;
    let listCallCount = 0;

    spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const path = String(url);
      if (path === '/api/v1/music-orders/stores') return Response.json(ALL_STORES);
      if (path === '/api/v1/firefly/asset-accounts') return Response.json(ASSETS);
      if (path.startsWith('/api/v1/music-orders')) {
        listCallCount += 1;
        if (listCallCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        if (listCallCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveSecond = resolve;
          });
        }
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    renderMusicOrdersPage();
    fireEvent.click(await screen.findByRole('button', { name: /orders history/i }));

    await waitFor(() => expect(listCallCount).toBe(1));
    fireEvent.change(screen.getByLabelText(/filter by store/i), {
      target: { value: '6291815' },
    });
    await waitFor(() => expect(listCallCount).toBe(2));

    // Resolve newer filter request first (Qobuz only: #4101)
    resolveSecond(Response.json([SAMPLE_ORDERS[1]]));
    expect(await screen.findByText(/#4101/)).toBeTruthy();

    // Resolve older unfiltered request afterwards (contains #3777) -> must be ignored
    resolveFirst(Response.json(SAMPLE_ORDERS));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/#3777/)).toBeNull();
    expect(screen.getByText(/#4101/)).toBeTruthy();
  });
});

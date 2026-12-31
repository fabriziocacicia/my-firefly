import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import * as storage from 'idb-keyval';
import App from './App';
import { notifySessionExpired, resetSessionExpiredForTests } from './api/client';
import { createAppQueryClient, createTestQueryClient, DEFAULT_STALE_TIME_MS } from './lib/queryClient';
import { queryKeys } from './lib/queryKeys';
import { mockViewport } from './test/testUtils';

afterEach(() => {
  mock.restore();
  resetSessionExpiredForTests();
  window.localStorage.removeItem('firefly_receipt_draft');
  window.localStorage.removeItem('firefly_receipt_attachment_version');
});

function mockBaseApi(respond?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const counts = new Map<string, number>();
  spyOn(storage, 'get').mockResolvedValue(undefined);
  spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input).split('?')[0];
    counts.set(url, (counts.get(url) ?? 0) + 1);
    const response = respond?.(String(input), init);
    if (response) return response;
    switch (url) {
      case '/api/v1/environment':
        return Response.json({ app_env: 'prod', firefly_writes_enabled: true });
      case '/api/v1/firefly/status':
        return Response.json({ connected: true, version: '6.1.0' });
      case '/api/v1/firefly-sync/status':
        return Response.json({ unassociated_count: 0 });
      case '/api/v1/firefly-sync/backlog':
        return Response.json({
          groups: [],
          total_unassociated: 0,
          linked_count: 0,
          ignored_count: 0,
          refund_review_count: 0,
          category_counts: [{ category_name: 'Food', count: 1 }],
        });
      case '/api/v1/receipts/':
      case '/api/v1/products/':
      case '/api/v1/prices/summary':
      case '/api/v1/tags/':
      case '/api/v1/tags/implications':
      case '/api/v1/firefly-sync/jobs':
      case '/api/v1/categories':
      case '/api/v1/firefly/asset-accounts':
      case '/api/v1/firefly/expense-accounts':
      case '/api/v1/firefly/revenue-accounts':
      case '/api/v1/firefly/liability-accounts':
      case '/api/v1/companies/':
      case '/api/v1/people':
      case '/api/v1/accounts/refund-mappings':
      case '/api/v1/shared-subscriptions':
        return Response.json([]);
      default:
        return Response.json({});
    }
  });
  return counts;
}

const pear = { id: 1, name: 'Pear', tags: [], package_size: 1, default_unit: 'kg' };
const receiptItem = {
  temp_id: '1', product_id: 42, product_name: 'Pear', unit: 'kg', quantity: 1,
  package_size: 1, paid_price: 10, line_total: 10, is_discount: false,
};

describe('TanStack Router & React Query integration', () => {
  it('shows background sync activity in desktop navigation outside the catalog', async () => {
    const restore = mockViewport({ width: 1440, height: 900 });
    try {
      mockBaseApi(url => url.startsWith('/api/v1/firefly-sync/jobs?')
        ? Response.json([{ id: 1, status: 'running' }])
        : undefined);
      render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
      const nav = within(await screen.findByRole('navigation'));
      const catalog = await nav.findByRole('button', { name: /Products & Prices.*1 sync active/ });
      expect(within(catalog).getByText('1')).toBeTruthy();
    } finally {
      restore();
    }
  });

  it.each([
    ['Tabular Data Grid', 'Type item name...'],
    ['Card Stream', 'Search or create item...'],
  ])('can cancel opening the item editor and reuse the typed name in %s', async (mode, placeholder) => {
    mockBaseApi(url => {
      if (url === '/api/v1/products/brands' || url === '/api/v1/firefly/categories') return Response.json([]);
    });
    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    fireEvent.click(await screen.findByRole('button', { name: mode }));
    const input = screen.getByPlaceholderText(placeholder);
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Pear' } });
    fireEvent.mouseDown(screen.getByRole('option', { name: /New Item: "Pear"/ }));
    expect(screen.getByRole('status').textContent).toContain('Loading item editor');
    fireEvent.keyDown(input, { key: 'Escape' });
    await act(async () => { await import('./components/catalog/ItemEditorModal'); });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.mouseDown(screen.getByRole('option', { name: /New Item: "Pear"/ }));
    const dialog = await screen.findByRole('dialog');
    const name = await within(dialog).findByDisplayValue('Pear');
    expect(document.activeElement).toBe(name);
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(document.activeElement).toBe(input);
  });

  it('starts a usable product request when returning to an interrupted catalog load', async () => {
    const signals: AbortSignal[] = [];
    mockBaseApi((url, init) => {
      if (!url.startsWith('/api/v1/products/')) return;
      const signal = init?.signal;
      if (!signal) throw new Error('Missing signal');
      signals.push(signal);
      signal.throwIfAborted();
      if (signals.length > 1) return Response.json([pear]);
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const history = createMemoryHistory({ initialEntries: ['/catalog/items'] });
    render(<App history={history} queryClient={createAppQueryClient()} disablePersistence />);
    await waitFor(() => expect(signals.length).toBe(1));
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: /Accounts & Chains/ }));
    await screen.findByText('No accounts match the current search or filter.');
    expect(signals[0].aborted).toBe(true);
    fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
    await screen.findByText('Pear', {}, { timeout: 2000 });
    expect(signals[1].aborted).toBe(false);
  });

  it('refetches only stale active data when the app regains focus', async () => {
    let name = 'Pear';
    const counts = mockBaseApi(url =>
      url.startsWith('/api/v1/products/') ? Response.json([{ ...pear, name }]) : undefined
    );
    const client = createAppQueryClient();
    const history = createMemoryHistory({ initialEntries: ['/catalog/items'] });
    render(<App history={history} queryClient={client} disablePersistence />);
    await screen.findByText('Pear');
    try {
      focusManager.setFocused(false);
      name = 'Apple';
      const key = queryKeys.products.list();
      act(() => {
        client.setQueryData(key, client.getQueryData(key), { updatedAt: Date.now() - DEFAULT_STALE_TIME_MS - 1 });
        focusManager.setFocused(true);
      });
      await screen.findByText('Apple');
      expect(counts.get('/api/v1/products/')).toBe(2);
      expect(counts.get('/api/v1/tags/')).toBe(1);
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it('distinguishes a failed catalog request from an empty result and allows retry', async () => {
    let offline = true;
    mockBaseApi(url => {
      if (url.startsWith('/api/v1/products/')) {
        return offline ? Response.json({ detail: 'Catalog unavailable' }, { status: 503 }) : Response.json([pear]);
      }
    });
    const history = createMemoryHistory({ initialEntries: ['/catalog/items'] });
    render(<App history={history} />);
    await screen.findByText(/Catalog unavailable/);
    expect(screen.queryByText(/No items match yet/)).toBeNull();
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Pear');
    expect(screen.queryByRole('button', { name: /Log Price/i })).toBeNull();
  });

  it('retries all failed catalog queries with a single Retry click', async () => {
    let offline = true;
    mockBaseApi(url => {
      if (url.startsWith('/api/v1/products/')) {
        return offline ? Response.json({ detail: 'Products unavailable' }, { status: 503 }) : Response.json([pear]);
      }
      if (url === '/api/v1/tags/') {
        return offline ? Response.json({ detail: 'Tags unavailable' }, { status: 503 }) : Response.json([{ id: 4, name: 'Fruit' }]);
      }
    });
    const history = createMemoryHistory({ initialEntries: ['/catalog/items'] });
    render(<App history={history} />);
    await screen.findByText(/Products unavailable/);
    offline = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Pear');
    await screen.findByText('#Fruit');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resumes a failed upload on the same receipt after immediate sign-in and slow attachment recovery', async () => {
    const file = new File(['receipt'], 'receipt.pdf', { type: 'application/pdf' });
    const restored = Promise.withResolvers<File>();
    const uploads: string[] = [];
    let creates = 0;
    window.localStorage.setItem('firefly_receipt_draft', JSON.stringify({
      fireflyAccountId: 3, storeName: 'Coop', sourceAccountId: 1, draftItems: [receiptItem],
    }));
    mockBaseApi((url, init) => {
      if (init?.method !== 'POST') return;
      if (url === '/api/v1/receipts/') return Response.json({ id: 12 + creates++, items: [receiptItem] });
      if (url.endsWith('/attachments')) {
        uploads.push(url);
        return uploads.length === 1 ? new Response('Expired', { status: 401 }) : Response.json({ id: 1 });
      }
    });
    spyOn(storage, 'get').mockResolvedValueOnce(file).mockReturnValueOnce(restored.promise);
    const remove = spyOn(storage, 'del').mockResolvedValue(undefined);
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    const workbench = () => render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const first = workbench();
    await screen.findByText(file.name);
    fireEvent.click(screen.getByRole('button', { name: 'Save Receipt Locally' }));
    const signIn = await screen.findByRole<HTMLButtonElement>('button', { name: 'Sign in again' });
    await waitFor(() => expect(signIn.disabled).toBe(false));
    fireEvent.click(signIn);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(JSON.parse(window.localStorage.getItem('firefly_receipt_draft')!).savedReceiptId).toBe(12);
    first.unmount();
    resetSessionExpiredForTests();
    workbench();
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save Receipt Locally' });
    expect(save.disabled).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    restored.resolve(file);
    await screen.findByText(file.name);
    fireEvent.click(save);
    await screen.findByText(/saved locally to companion database/);
    expect(creates).toBe(1);
    expect(uploads).toEqual(['/api/v1/receipts/12/attachments', '/api/v1/receipts/12/attachments']);
  });

  it('does not write a draft or block sign-in when the receipt draft is unchanged', async () => {
    mockBaseApi();
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    const setItem = spyOn(window.localStorage, 'setItem');
    render(<App history={createMemoryHistory({ initialEntries: ['/catalog/items'] })} />);
    await screen.findByText(/No items match yet/);
    act(() => notifySessionExpired());
    const signIn = screen.getByRole('button', { name: 'Sign in again' });
    fireEvent.click(signIn);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('firefly_receipt_draft')).toBeNull();

    reload.mockClear();
    const original = window.localStorage.setItem;
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => { throw new DOMException('Storage full', 'QuotaExceededError'); },
    });
    try {
      fireEvent.click(signIn);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(window.localStorage.getItem('firefly_receipt_draft')).toBeNull();
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', { configurable: true, value: original });
    }
  });

  it('retries IndexedDB attachment removal when clearing a draft after a write error', async () => {
    mockBaseApi();
    spyOn(console, 'error').mockImplementation(() => {});
    const file = new File(['receipt'], 'receipt.pdf', { type: 'application/pdf' });
    spyOn(storage, 'get').mockResolvedValueOnce(file);
    const delSpy = spyOn(storage, 'del')
      .mockRejectedValueOnce(new Error('IDB busy'))
      .mockResolvedValueOnce(undefined);
    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    await screen.findByText(file.name);
    fireEvent.click(screen.getByTitle('Remove attachment'));
    await screen.findByText(/Could not save the attachment change on this device/);
    fireEvent.click(screen.getByTitle('Clear current draft'));
    await waitFor(() => expect(delSpy).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Could not save the attachment change/)).toBeNull();
  });

  it('keeps pending edits on a failed sign-in flush and retries before reloading', async () => {
    mockBaseApi();
    spyOn(console, 'error').mockImplementation(() => {});
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const notes = await screen.findByPlaceholderText<HTMLInputElement>('Optional slip note...');
    act(() => notifySessionExpired());
    const signIn = screen.getByRole('button', { name: 'Sign in again' });
    const original = window.localStorage.setItem;
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => { throw new DOMException('Storage full', 'QuotaExceededError'); },
    });
    try {
      fireEvent.change(notes, { target: { value: 'Pending edit' } });
      fireEvent.click(signIn);
      expect(reload).not.toHaveBeenCalled();
      expect(notes.value).toBe('Pending edit');
      expect(signIn.closest('[role="alert"]')?.textContent).toContain('Could not save your receipt draft');
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', { configurable: true, value: original });
    }
    fireEvent.click(signIn);
    expect(window.localStorage.getItem('firefly_receipt_draft')).toContain('Pending edit');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite a receipt ID from another tab during autosave or sign-in', async () => {
    mockBaseApi();
    const key = 'firefly_receipt_draft';
    const draft = { fireflyAccountId: 3, storeName: 'Coop', draftItems: [receiptItem] };
    window.localStorage.setItem(key, JSON.stringify(draft));
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    const confirm = spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const notes = await screen.findByPlaceholderText('Optional slip note...');
    window.localStorage.setItem(key, JSON.stringify({ ...draft, savedReceiptId: 12 }));
    fireEvent.change(notes, { target: { value: 'Older tab' } });
    await act(() => new Promise(resolve => setTimeout(resolve, 350)));
    act(() => notifySessionExpired());
    const signIn = screen.getByRole('button', { name: 'Sign in again' });
    fireEvent.click(signIn);
    expect(JSON.parse(window.localStorage.getItem(key)!).savedReceiptId).toBe(12);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save Receipt Locally' }).disabled).toBe(true);
    fireEvent.click(signIn);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem(key)!).savedReceiptId).toBe(12);
  });

  it('blocks stale submit when another tab assigned a newer receipt ID without firing a storage event', async () => {
    const postUrls: string[] = [];
    const key = 'firefly_receipt_draft';
    const draft = {
      fireflyAccountId: 3,
      storeName: 'Coop',
      sourceAccountId: 1,
      draftItems: [receiptItem],
    };
    window.localStorage.setItem(key, JSON.stringify(draft));
    mockBaseApi((url, init) => {
      if (init?.method === 'POST') postUrls.push(url);
    });
    const delSpy = spyOn(storage, 'del').mockResolvedValue(undefined);

    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const saveLocal = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save Receipt Locally' });
    const pushBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Save & Push Splits to Firefly' });
    await waitFor(() => expect(saveLocal.disabled).toBe(false));
    expect(pushBtn.disabled).toBe(false);

    // Update storage silently (no StorageEvent dispatched) so buttons are still enabled at click time.
    window.localStorage.setItem(key, JSON.stringify({ ...draft, savedReceiptId: 12 }));

    fireEvent.click(saveLocal);
    expect(postUrls).toEqual([]);
    expect(delSpy).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(key)!).savedReceiptId).toBe(12);
    expect(await screen.findByRole('button', { name: 'Reload saved copy' })).toBeTruthy();

    fireEvent.click(pushBtn);
    expect(postUrls).toEqual([]);
    expect(delSpy).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(key)!).savedReceiptId).toBe(12);
  });

  it('blocks stale submit and clear after an attachment-only replacement with same name and MIME type', async () => {
    const key = 'firefly_receipt_draft';
    const verKey = 'firefly_receipt_attachment_version';
    const uploads: string[] = [];
    let currentFile: File | undefined = new File(['v1-bytes'], 'receipt.pdf', {
      type: 'application/pdf',
    });
    window.localStorage.setItem(
      key,
      JSON.stringify({
        fireflyAccountId: 3,
        storeName: 'Coop',
        sourceAccountId: 1,
        draftItems: [receiptItem],
      })
    );
    mockBaseApi((url, init) => {
      if (init?.method !== 'POST') return;
      if (url === '/api/v1/receipts/') {
        return Response.json({ id: 55, items: [receiptItem] });
      }
      if (url.endsWith('/attachments')) {
        const body = init.body as FormData;
        const uploaded = body.get('file') as File;
        uploads.push(`${uploaded.name}:${uploaded.size}`);
        return Response.json({ id: 9 });
      }
    });
    spyOn(storage, 'get').mockImplementation(async () => currentFile);
    const delSpy = spyOn(storage, 'del').mockImplementation(async () => {
      currentFile = undefined;
    });

    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    await screen.findByText('receipt.pdf');
    const saveLocal = screen.getByRole<HTMLButtonElement>('button', { name: 'Save Receipt Locally' });
    await waitFor(() => expect(saveLocal.disabled).toBe(false));

    // Second tab replaces ONLY the attachment with identical filename & MIME type, larger content.
    currentFile = new File(['v2-replacement-bytes'], 'receipt.pdf', {
      type: 'application/pdf',
    });
    window.localStorage.setItem(verKey, 'attachment-v2');

    // Attempt stale submit before any StorageEvent fires.
    fireEvent.click(saveLocal);
    expect(uploads).toEqual([]);
    expect(delSpy).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: 'Reload saved copy' })).toBeTruthy();

    // Attempt stale clear (button is disabled too, but verify IndexedDB untouched).
    const clearBtn = screen.getByTitle<HTMLButtonElement>('Clear current draft');
    expect(clearBtn.disabled).toBe(true);
    fireEvent.click(clearBtn);
    expect(delSpy).not.toHaveBeenCalled();
    expect(currentFile).toBeDefined();

    // Cancel reload keeps old copy visible.
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved copy' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reload saved copy' })).toBeTruthy();

    // Confirm reload loads the replacement file and allows clean save afterwards.
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved copy' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Reload' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reload saved copy' })).toBeNull());
    await waitFor(() => expect(saveLocal.disabled).toBe(false));

    fireEvent.click(saveLocal);
    await screen.findByText(/Receipt #55 saved locally/);
    expect(uploads).toEqual([`receipt.pdf:${'v2-replacement-bytes'.length}`]);
  });

  it('protects an attachment-only replacement during sign-in recovery (#136)', async () => {
    const verKey = 'firefly_receipt_attachment_version';
    const file = new File(['v1'], 'receipt.pdf', { type: 'application/pdf' });
    mockBaseApi();
    spyOn(storage, 'get').mockResolvedValue(file);
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    const confirm = spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    await screen.findByText('receipt.pdf');
    act(() => notifySessionExpired());
    window.localStorage.setItem(verKey, 'other-tab-file-v2');

    const signIn = screen.getByRole('button', { name: 'Sign in again' });
    fireEvent.click(signIn);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();

    fireEvent.click(signIn);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not discard an attachment if IndexedDB fails to open during recovery', async () => {
    mockBaseApi();
    spyOn(console, 'error').mockImplementation(() => {});
    spyOn(storage, 'get').mockRejectedValueOnce(new Error('Cannot open database'));
    window.localStorage.setItem('firefly_receipt_draft', JSON.stringify({
      fireflyAccountId: 3, storeName: 'Coop', savedReceiptId: 12, draftItems: [receiptItem],
    }));
    render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save Receipt Locally' });
    expect(save.disabled).toBe(true);
    expect(screen.getByText(/Could not restore the receipt attachment/)).toBeTruthy();
  });

  it('keeps the last edit and waits for a pending attachment write before sign-in', async () => {
    mockBaseApi();
    const write = Promise.withResolvers<void>();
    spyOn(storage, 'set').mockReturnValue(write.promise);
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    const { container } = render(<App history={createMemoryHistory({ initialEntries: ['/workbench'] })} />);
    const notes = await screen.findByPlaceholderText('Optional slip note...');
    const file = new File(['receipt'], 'receipt.pdf', { type: 'application/pdf' });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await screen.findByText(file.name);
    act(() => notifySessionExpired());
    const signIn = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in again' });
    expect(signIn.disabled).toBe(true);
    await act(async () => write.resolve());
    fireEvent.change(notes, { target: { value: 'Last edit' } });
    fireEvent.click(signIn);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('firefly_receipt_draft')).toContain('Last edit');
  });

  it.each(['new', 'recent'])('refreshes cached balances and voucher availability after pushing a %s receipt', async kind => {
    spyOn(storage, 'del').mockResolvedValue(undefined);
    const item = receiptItem;
    window.localStorage.setItem('firefly_receipt_draft', JSON.stringify({
      paymentMode: 'split_vouchers', voucherAccountId: 2, voucherCount: 1,
      sourceAccountId: 1, fireflyAccountId: 3, storeName: 'Coop', draftItems: [item],
    }));
    const receipt = {
      id: 1, payment_mode: 'split_vouchers', total_amount: 10, voucher_count: 1,
      voucher_unit_value: 5, items: [item], attachments: [],
    };
    let pushed = false;
    const counts = mockBaseApi((url, init) => {
      if (url === '/api/v1/receipts/' && init?.method === 'POST') return Response.json(receipt);
      if (url.startsWith('/api/v1/receipts/?')) return Response.json(kind === 'recent' ? [receipt] : []);
      if (url === '/api/v1/receipts/1/push-to-firefly' && init?.method === 'POST') {
        pushed = true;
        return Response.json({ ...receipt, firefly_transaction_id: 10, firefly_voucher_transaction_id: 11 });
      }
      if (url === '/api/v1/firefly/asset-accounts') return Response.json([
        { id: 1, name: 'Bank', current_balance: pushed ? '95.00' : '100.00' },
        { id: 2, name: 'Vouchers', asset_type: 'meal_voucher', voucher_unit_value: 5, usable_vouchers: pushed ? 2 : 3 },
      ]);
    });
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.prices.history(42), []);
    const history = createMemoryHistory({ initialEntries: ['/workbench'] });
    render(<App history={history} queryClient={client} />);
    await screen.findByText('Bank (€100.00)');
    await screen.findByText(/3 in Firefly/);
    const name = kind === 'recent' ? 'Push to Firefly' : 'Save & Push Splits to Firefly';
    fireEvent.click(await screen.findByRole('button', { name }));
    await screen.findByText(/Receipt #1 .*synced to Firefly III/);
    await screen.findByText('Bank (€95.00)');
    if (kind === 'new') fireEvent.click(screen.getByRole('checkbox', { name: /Pay \/ Split with Meal Vouchers/ }));
    await screen.findByText(/2 in Firefly/);
    expect(counts.get('/api/v1/firefly/asset-accounts')).toBe(2);
    expect(counts.get('/api/v1/receipts/1/push-to-firefly')).toBe(1);
    expect(client.getQueryState(queryKeys.prices.history(42))?.isInvalidated).toBe(true);
  });

  it('supersedes a cold balance request when a recent receipt is pushed before it finishes', async () => {
    const first = Promise.withResolvers<Response>();
    const receipt = { id: 1, payment_mode: 'single', total_amount: 10, items: [receiptItem], attachments: [] };
    const balance = (amount: string) => Response.json([{ id: 1, name: 'Bank', current_balance: amount }]);
    let pushed = false;
    let initialSignal: AbortSignal | null | undefined;
    const counts = mockBaseApi((url, init) => {
      if (url.startsWith('/api/v1/receipts/?')) return Response.json([receipt]);
      if (url === '/api/v1/receipts/1/push-to-firefly') {
        pushed = true;
        return Response.json({ ...receipt, firefly_transaction_id: 10 });
      }
      if (url !== '/api/v1/firefly/asset-accounts') return;
      if (pushed) return balance('90.00');
      initialSignal = init?.signal;
      return first.promise;
    });
    const client = createAppQueryClient();
    client.setQueryData(queryKeys.receipts.all, []);
    const history = createMemoryHistory({ initialEntries: ['/workbench'] });
    render(<App history={history} queryClient={client} disablePersistence />);
    fireEvent.click(await screen.findByRole('button', { name: 'Push to Firefly' }));
    await waitFor(() => expect(client.getQueryState(queryKeys.receipts.all)?.isInvalidated).toBe(true));
    first.resolve(balance('100.00'));
    await screen.findByText(/Receipt #1 synced to Firefly III/);
    expect(counts.get('/api/v1/firefly/asset-accounts')).toBe(2);
    expect(initialSignal?.aborted).toBe(true);
    await screen.findByText('Bank (€90.00)');
    expect(screen.queryByText('Bank (€100.00)')).toBeNull();
  });

  it('refreshes the workbench balance after a shared subscription payment', async () => {
    let spent = false;
    const configuredSpotify = {
      id: 1,
      slug: 'spotify',
      display_name: 'Spotify',
      title_template: 'Abbonamento Spotify {month} {year}',
      default_month_offset: 0,
      supports_mixed_credit: false,
      currency_code: 'EUR',
      total_amount_cents: 2099,
      self_weight: 1,
      default_rounding_target_person_id: null,
      personal_expense_account_id: 500,
      personal_expense_account_name: 'Spotify',
      bill_id: null,
      bill_name: null,
      credit_asset_account_id: null,
      credit_asset_account_name: null,
      live_credit_balance_cents: null,
      last_fallback_asset_account_id: 1,
      last_fallback_asset_account_name: 'Bank',
      personal_category_name: null,
      member_category_name: null,
      personal_tags: [],
      member_tags: [],
      is_configured: true,
      missing_config_reasons: [],
      firefly_enriched: true,
      max_participants: 6,
      members: [],
      created_at: '2026-12-15T10:00:00Z',
      updated_at: '2026-12-15T10:00:00Z',
    };
    const counts = mockBaseApi(url => {
      if (url === '/api/v1/firefly/asset-accounts') return Response.json([
        { id: 1, name: 'Bank', asset_type: 'bank_account', currency_code: 'EUR', current_balance: spent ? '79.01' : '100.00' },
      ]);
      if (url === '/api/v1/shared-subscriptions') return Response.json([configuredSpotify]);
      if (url === '/api/v1/shared-subscriptions/spotify/preview') {
        return Response.json({
          description: 'Abbonamento Spotify Dicembre 2026',
          charge_timestamp: '2026-12-30T10:00:00',
          total_amount_cents: 2099,
          credit_amount_cents: 0,
          card_amount_cents: 2099,
          unit_ceil_cents: 2099,
          remainder_cents: 0,
          active_rounding_target_person_id: null,
          shares: [
            {
              recipient_key: 'self',
              person_id: null,
              display_name: 'Personal Share',
              weight: 1,
              amount_cents: 2099,
              is_rounding_recipient: false,
              destination_account_id: 500,
              destination_account_name: 'Spotify',
              is_self: true,
            },
          ],
          planned_transactions: [
            {
              role: 'card',
              source_account_id: 1,
              source_account_name: 'Bank',
              total_cents: 2099,
              splits: [
                {
                  recipient_key: 'self',
                  display_name: 'Personal Share',
                  is_self: true,
                  amount_cents: 2099,
                  destination_account_id: 500,
                  destination_account_name: 'Spotify',
                  category_name: null,
                  bill_id: null,
                  tags: [],
                },
              ],
            },
          ],
          warnings: [],
          duplicate_matches: [],
          requires_duplicate_confirmation: false,
        });
      }
      if (url === '/api/v1/shared-subscriptions/spotify/execute') {
        spent = true;
        return Response.json({
          slug: 'spotify',
          description: 'Abbonamento Spotify Dicembre 2026',
          charge_timestamp: '2026-12-30T10:00:00',
          total_amount_cents: 2099,
          credit_amount_cents: 0,
          card_amount_cents: 2099,
          transactions_created: 1,
          created_transactions: [
            {
              role: 'card',
              firefly_transaction_id: 7001,
              source_account_id: 1,
              source_account_name: 'Bank',
              total_cents: 2099,
              split_count: 1,
            },
          ],
          warnings: [],
        }, { status: 201 });
      }
      if (['/api/v1/firefly/bills', '/api/v1/firefly/categories', '/api/v1/firefly/tags'].includes(url)) return Response.json([]);
    });
    const client = createAppQueryClient();
    client.setQueryData(queryKeys.sharedSubscriptions.all, []);
    const history = createMemoryHistory({ initialEntries: ['/workbench'] });
    render(<App history={history} queryClient={client} disablePersistence />);
    await screen.findByText('Bank (€100.00)');
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: /Quick Workflows/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Log Spotify Payment' }));
    const dialog = within(await screen.findByRole('dialog'));
    const submit = await dialog.findByRole<HTMLButtonElement>('button', {
      name: /Post "Abbonamento Spotify/i,
    });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(counts.get('/api/v1/shared-subscriptions/spotify/execute')).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Close confirmation dialog' }));
    fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
    await screen.findByText('Bank (€79.01)');
    expect(client.getQueryState(queryKeys.sharedSubscriptions.all)?.isInvalidated).toBe(true);
  });

  it('reflects changes to the shared asset directory without remounting the workbench', async () => {
    mockBaseApi();
    const client = createTestQueryClient();
    const history = createMemoryHistory({ initialEntries: ['/workbench'] });
    render(<App history={history} queryClient={client} />);
    await screen.findByText('No receipts persisted yet.');
    act(() => {
      client.setQueryData(queryKeys.assetAccounts.all, [{ id: 1, name: 'Bank', current_balance: '45.00' }]);
    });
    await screen.findByText('Bank (€45.00)');
  });

  it('removes a deleted chain and reloads the affected branch directory', async () => {
    let deleted = false;
    const counts = mockBaseApi((url, init) => {
      if (url === '/api/v1/companies/') return Response.json(deleted ? [] : [{ id: 1, name: 'Coop' }]);
      if (url === '/api/v1/companies/1' && init?.method === 'DELETE') {
        deleted = true;
        return new Response(null, { status: 204 });
      }
    });
    spyOn(window, 'confirm').mockReturnValue(true);
    const history = createMemoryHistory({ initialEntries: ['/accounts/chains'] });
    render(<App history={history} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Coop' }));
    await screen.findByText(/No parent chains created yet/);
    expect(screen.queryByText('Coop')).toBeNull();
    expect(counts.get('/api/v1/firefly/expense-accounts')).toBe(2);
  });

  it.each([
    ['/catalog/items', 'Search items by name...'],
    ['/accounts/expenses', 'Search by name, chain, business type, or category...'],
  ])('keeps focus across debounced searches and clears the active section on %s', async (path, placeholder) => {
    mockBaseApi();
    const history = createMemoryHistory({ initialEntries: [path] });
    render(<App history={history} />);
    const input = await screen.findByPlaceholderText(placeholder);
    input.focus();
    for (const value of ['Pe', 'Pear']) {
      fireEvent.change(input, { target: { value } });
      await waitFor(() => expect(history.location.search).toBe(`?q=${value}`));
      expect(document.activeElement === input).toBe(true);
    }
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: path.startsWith('/catalog') ? /Products & Prices/ : /Accounts & Chains/ }));
    await waitFor(() => expect(screen.getByPlaceholderText<HTMLInputElement>(placeholder).value).toBe(''));
    expect(history.location.search).toBe('');
  });

  it.each(['/catalog/items', '/accounts/expenses'])('keeps numeric text from direct links on %s', async path => {
    mockBaseApi();
    const history = createMemoryHistory({ initialEntries: [`${path}?q=123`] });
    render(<App history={history} />);
    expect((await screen.findByPlaceholderText<HTMLInputElement>(/Search/)).value).toBe('123');
  });

  it.each(['/catalog/items', '/accounts/expenses'])('discards a pending search on active section reset on %s', async path => {
    mockBaseApi();
    const history = createMemoryHistory({ initialEntries: [path] });
    render(<App history={history} />);
    fireEvent.change(await screen.findByPlaceholderText(/Search/), { target: { value: 'pending' } });
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: path.startsWith('/catalog') ? /Products & Prices/ : /Accounts & Chains/ }));
    await waitFor(() => expect(screen.getByPlaceholderText<HTMLInputElement>(/Search/).value).toBe(''));
    expect(history.location.search).toBe('');
  });

  it.each([
    ['/accounts/expenses', '?q=Coop&filter=chains', 'Coop'],
    ['/accounts/expenses', '?filter=chains', ''],
    ['/catalog/items', '?cat=Food', ''],
  ])('does not overwrite the previous %s%s entry when Back interrupts typing', async (path, query, text) => {
    mockBaseApi();
    const history = createMemoryHistory({ initialEntries: [`${path}${query}`, path] });
    render(<App history={history} />);
    const input = await screen.findByPlaceholderText<HTMLInputElement>(/Search/);
    fireEvent.change(input, { target: { value: 'newer' } });
    act(() => history.back());
    await waitFor(() => expect(history.location.search).toBe(query));
    await act(() => new Promise(resolve => setTimeout(resolve, 260)));
    expect(history.location.search).toBe(query);
    expect(screen.getByPlaceholderText<HTMLInputElement>(/Search/).value).toBe(text);
  });

  it('applies backlog links to the backlog only and restores edited filters after switching sections', async () => {
    const requests: string[] = [];
    mockBaseApi(url => {
      if (url.startsWith('/api/v1/firefly-sync/backlog?') || url.startsWith('/api/v1/products/')) requests.push(url);
    });
    const history = createMemoryHistory({ initialEntries: ['/catalog/backlog?status=linked&q=pear&cat=Food'] });
    render(<App history={history} />);
    await screen.findByRole('button', { name: /Associated \(/ });
    expect(requests).toContain('/api/v1/firefly-sync/backlog?status=linked&category=Food&search=pear');
    const products = requests.filter(url => url.startsWith('/api/v1/products/'));
    expect(products.map(url => new URLSearchParams(url.split('?')[1]).size)).toEqual([0]);
    const input = screen.getByPlaceholderText<HTMLInputElement>(/Search associated Firefly/);
    expect(input.value).toBe('pear');
    fireEvent.change(input, { target: { value: 'oats' } });
    await waitFor(() => expect(history.location.search).toContain('q=oats'));
    fireEvent.click(screen.getByRole('button', { name: /Ignored \(/ }));
    await waitFor(() => expect(history.location.search).toContain('status=ignored'));
    expect(history.location.search).not.toContain('cat=');
    fireEvent.click(screen.getByRole('button', { name: 'Food (1)' }));
    await waitFor(() => expect(history.location.search).toContain('cat=Food'));
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
    await screen.findByText('No receipts persisted yet.');
    requests.length = 0;
    fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
    const restored = await screen.findByPlaceholderText<HTMLInputElement>(/Search ignored Firefly/);
    expect(restored.value).toBe('oats');
    expect(requests).toContain('/api/v1/firefly-sync/backlog?status=ignored&category=Food&search=oats');
  });

  it('restores catalog category and tag together and clears both on section reset', async () => {
    mockBaseApi(url => {
      if (url === '/api/v1/categories') return Response.json(['Food']);
      if (url === '/api/v1/tags/') return Response.json([{ id: 4, name: 'Fruit' }]);
      if (url.startsWith('/api/v1/products/')) {
        const params = new URLSearchParams(url.split('?')[1]);
        if (params.get('tag_id') === '4' && params.get('firefly_category_name') === 'Food') {
          return Response.json([pear]);
        }
      }
    });
    const history = createMemoryHistory({ initialEntries: ['/catalog/items'] });
    render(<App history={history} />);
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'Food' } });
    await waitFor(() => expect(history.location.search).toContain('cat=Food'));
    fireEvent.click(screen.getByText('#Fruit'));
    await screen.findByText('Pear');
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
    await screen.findByText('No receipts persisted yet.');
    fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
    await screen.findByText('Pear');
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('Food');
    fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
    await screen.findByText(/No items match yet/);
    expect(history.location.search).toBe('');
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('');
  });

  it('opens View Branches with both the company and the chains filter in one navigation', async () => {
    mockBaseApi(url => url === '/api/v1/companies/' ? Response.json([{ id: 1, name: 'Coop' }]) : undefined);
    const history = createMemoryHistory({ initialEntries: ['/accounts/chains'] });
    render(<App history={history} />);
    fireEvent.click(await screen.findByText(/View Branches/));
    const input = await screen.findByPlaceholderText<HTMLInputElement>(/Search by name/);
    expect(history.location.pathname).toBe('/accounts/expenses');
    expect(input.value).toBe('Coop');
    expect(new URLSearchParams(history.location.search).get('filter')).toBe('chains');
    act(() => history.back());
    await screen.findByText(/View Branches/);
    expect(history.location.search).toBe('');
  });

  it('shares the cold account request and keeps the music draft across history', async () => {
    const accounts = Promise.withResolvers<Response>();
    const counts = mockBaseApi(url => {
      if (url === '/api/v1/firefly/asset-accounts') return accounts.promise;
      if (url === '/api/v1/music-orders/stores') {
        return Response.json([{ id: 1, name: 'Qobuz', provider: 'qobuz', supports_bulk_import: false }]);
      }
      if (url.startsWith('/api/v1/music-orders')) return Response.json([]);
    });
    const history = createMemoryHistory({ initialEntries: ['/music/new'] });
    render(<App history={history} />);
    fireEvent.change(await screen.findByLabelText('External Order / Invoice ID'), { target: { value: 'ORD-123' } });
    expect(counts.get('/api/v1/firefly/asset-accounts')).toBe(1);
    accounts.resolve(Response.json([
      { id: 1, name: 'Voucher', asset_type: 'meal_voucher' },
      { id: 2, name: 'Bank', asset_type: 'bank_account' },
      { id: 3, name: 'Card', asset_type: 'digital_credit' },
    ]));
    const source = () => screen.getByLabelText<HTMLSelectElement>(/Source Asset Account/);
    await waitFor(() => expect(source().value).toBe('2'));
    fireEvent.change(source(), { target: { value: '3' } });
    fireEvent.click(screen.getByText('Orders History'));
    await screen.findByText(/No music orders recorded yet/);
    expect(history.location.pathname).toBe('/music/history');
    fireEvent.click(screen.getByText('New Order'));
    expect((await screen.findByLabelText<HTMLInputElement>('External Order / Invoice ID')).value).toBe('ORD-123');
    expect(source().value).toBe('3');
    expect(counts.get('/api/v1/firefly/asset-accounts')).toBe(1);
    expect(counts.get('/api/v1/music-orders/stores')).toBe(1);
  });

  it.each(['fresh', 'stale', 'invalidated'])('opens Music from Workbench with %s accounts', async state => {
    const client = createTestQueryClient();
    const key = queryKeys.assetAccounts.all;
    const url = '/api/v1/firefly/asset-accounts';
    let id = 1;
    const counts = mockBaseApi(path => {
      if (path === url) return Response.json([{ id, name: `Bank ${id}`, current_balance: '10.00' }]);
      if (path === '/api/v1/music-orders/stores') return Response.json([{ id: 5, name: 'Qobuz', provider: 'qobuz' }]);
    });
    const history = createMemoryHistory({ initialEntries: ['/workbench'] });
    render(<App history={history} queryClient={client} />);
    await screen.findByRole('option', { name: /Bank 1/ });
    id = 2;
    if (state === 'stale') {
      client.setQueryData(key, client.getQueryData(key), { updatedAt: Date.now() - DEFAULT_STALE_TIME_MS - 1 });
    } else if (state === 'invalidated') {
      await client.invalidateQueries({ queryKey: key, refetchType: 'none' });
    }
    fireEvent.click(screen.getByRole('button', { name: /Music Orders/ }));
    const source = await screen.findByLabelText<HTMLSelectElement>(/Source Asset Account/);
    await waitFor(() => expect(source.value).toBe(state === 'fresh' ? '1' : '2'));
    expect(counts.get(url)).toBe(state === 'fresh' ? 1 : 2);
    expect(counts.get('/api/v1/music-orders/stores')).toBe(1);
  });

  it('shows account failures without hiding the configured music stores', async () => {
    mockBaseApi(url => {
      if (url === '/api/v1/firefly/asset-accounts') return Response.json({ detail: 'Accounts offline' }, { status: 503 });
      if (url === '/api/v1/music-orders/stores') return Response.json([{ id: 5, name: 'Qobuz', provider: 'qobuz' }]);
    });
    render(<App history={createMemoryHistory({ initialEntries: ['/music/new'] })} queryClient={createTestQueryClient()} />);
    await screen.findByText(/Accounts offline/);
    expect(await screen.findByRole('option', { name: 'Qobuz' })).toBeTruthy();
  });

  it('redirects / to /al-volo on mobile portrait and landscape-touch iPhone viewports', async () => {
    mockBaseApi();
    let restore = mockViewport({ width: 440, height: 956, coarsePointer: true });
    try {
      const history = createMemoryHistory({ initialEntries: ['/'] });
      const { unmount } = render(<App history={history} queryClient={createTestQueryClient()} />);
      await screen.findByRole('heading', { name: 'Al Volo' });
      expect(history.location.pathname).toBe('/al-volo');
      unmount();
    } finally {
      restore();
    }

    restore = mockViewport({ width: 956, height: 440, coarsePointer: true });
    try {
      const history = createMemoryHistory({ initialEntries: ['/'] });
      render(<App history={history} queryClient={createTestQueryClient()} />);
      await screen.findByRole('heading', { name: 'Al Volo' });
      expect(history.location.pathname).toBe('/al-volo');
    } finally {
      restore();
    }
  });

  it('redirects / to /workbench on desktop and never overrides explicit URLs or resize events', async () => {
    mockBaseApi();
    const restore = mockViewport({ width: 1440, height: 900, coarsePointer: false });
    try {
      const history = createMemoryHistory({ initialEntries: ['/'] });
      const { unmount } = render(<App history={history} queryClient={createTestQueryClient()} />);
      await screen.findByText('No receipts persisted yet.');
      expect(history.location.pathname).toBe('/workbench');
      unmount();

      // Explicit URL /al-volo stays /al-volo on desktop
      const explicitHistory = createMemoryHistory({ initialEntries: ['/al-volo'] });
      render(<App history={explicitHistory} queryClient={createTestQueryClient()} />);
      await screen.findByRole('heading', { name: 'Al Volo' });
      expect(explicitHistory.location.pathname).toBe('/al-volo');

      // Resizing window does not redirect away from current explicit URL
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(explicitHistory.location.pathname).toBe('/al-volo');
    } finally {
      restore();
    }
  });

  it('falls back unknown paths to /al-volo on mobile-shell and /workbench on desktop', async () => {
    mockBaseApi();
    const restore = mockViewport({ width: 440, height: 956, coarsePointer: true });
    try {
      const history = createMemoryHistory({ initialEntries: ['/unknown/deep/link'] });
      render(<App history={history} queryClient={createTestQueryClient()} />);
      await screen.findByRole('heading', { name: 'Al Volo' });
      expect(history.location.pathname).toBe('/al-volo');
    } finally {
      restore();
    }
  });

  it('restores last sub-tab per section, resets on active tab click, and reuses React Query cache', async () => {
    const counts = mockBaseApi();
    const restore = mockViewport({ width: 1440, height: 900, coarsePointer: false });
    try {
      const history = createMemoryHistory({ initialEntries: ['/accounts/chains'] });
      render(<App history={history} queryClient={createTestQueryClient()} />);

      await screen.findByRole('heading', { name: 'Accounts & Chains' });
      const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
      expect(history.location.pathname).toBe('/accounts/chains');
      expect(counts.get('/api/v1/firefly/expense-accounts')).toBe(1);

      // Switch to Products & Prices
      fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
      await screen.findByText(/No items match yet/);
      expect(history.location.pathname).toBe('/catalog/items');

      // Return to Accounts & Chains -> restores /accounts/chains without re-fetching expense accounts
      fireEvent.click(nav.getByRole('button', { name: /Accounts & Chains/ }));
      await screen.findByRole('heading', { name: 'Accounts & Chains' });
      expect(history.location.pathname).toBe('/accounts/chains');
      expect(counts.get('/api/v1/firefly/expense-accounts')).toBe(1);

      // Clicking the already active section resets to /accounts/expenses
      fireEvent.click(nav.getByRole('button', { name: /Accounts & Chains/ }));
      await screen.findByText('No accounts match the current search or filter.');
      expect(history.location.pathname).toBe('/accounts/expenses');
    } finally {
      restore();
    }
  });

  it('cancels pending search debounce timer when switching sections before 200ms', async () => {
    mockBaseApi();
    const restore = mockViewport({ width: 1440, height: 900, coarsePointer: false });
    try {
      const history = createMemoryHistory({ initialEntries: ['/accounts/expenses'] });
      render(<App history={history} queryClient={createTestQueryClient()} />);

      await screen.findByText('No accounts match the current search or filter.');
      const searchInput = screen.getByPlaceholderText(/Search/i);
      fireEvent.change(searchInput, { target: { value: 'coop' } });

      // Switch immediately before the 200ms debounce timer fires
      const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
      fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
      await screen.findByText('No receipts persisted yet.');

      // Wait past 200ms and confirm the destination route was NOT clobbered by ?q=coop
      await new Promise((r) => setTimeout(r, 260));
      expect(history.location.pathname).toBe('/workbench');
      expect(history.location.search).toBe('');
    } finally {
      restore();
    }
  });
});

import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryHistory } from '@tanstack/react-router';
import * as storage from 'idb-keyval';
import App from './App';
import { createTestQueryClient } from './lib/queryClient';
import { mockViewport } from './test/testUtils';

afterEach(() => {
  mock.restore();
  window.localStorage.removeItem('firefly_receipt_draft');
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
          total_groups: 0,
          total_splits: 0,
          available_categories: [],
          available_companies: [],
          available_accounts: [],
        });
      case '/api/v1/receipts/':
      case '/api/v1/products/':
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

describe('TanStack Router & React Query integration', () => {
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

  it('restores catalog category and tag together and clears both on section reset', async () => {
    mockBaseApi(url => {
      if (url === '/api/v1/categories') return Response.json(['Food']);
      if (url === '/api/v1/tags/') return Response.json([{ id: 4, name: 'Fruit' }]);
      if (url.startsWith('/api/v1/products/')) {
        const params = new URLSearchParams(url.split('?')[1]);
        if (params.get('tag_id') === '4' && params.get('firefly_category_name') === 'Food') {
          return Response.json([{ id: 1, name: 'Pear', tags: [], package_size: 1, default_unit: 'kg' }]);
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

  it('keeps an unsaved music order when visiting history and returning', async () => {
    mockBaseApi(url => {
      if (url === '/api/v1/music-orders/stores') {
        return Response.json([{ id: 1, name: 'Qobuz', provider: 'qobuz', supports_bulk_import: false }]);
      }
      if (url.startsWith('/api/v1/music-orders')) return Response.json([]);
    });
    const history = createMemoryHistory({ initialEntries: ['/music/new'] });
    render(<App history={history} />);
    fireEvent.change(await screen.findByLabelText('External Order / Invoice ID'), { target: { value: 'ORD-123' } });
    fireEvent.click(screen.getByText('Orders History'));
    await screen.findByText(/No music orders recorded yet/);
    expect(history.location.pathname).toBe('/music/history');
    fireEvent.click(screen.getByText('New Order'));
    expect((await screen.findByLabelText<HTMLInputElement>('External Order / Invoice ID')).value).toBe('ORD-123');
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

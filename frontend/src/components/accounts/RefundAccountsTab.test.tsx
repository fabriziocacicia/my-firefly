import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { RefundAccountsTab } from './RefundAccountsTab';
import type { RefundAccountMapping } from '../../types';

const stores = [
  { id: 11, name: 'Market', active: true },
  { id: 12, name: 'Market', active: true },
  { id: 13, name: 'Corner shop', active: true },
];
const liabilities = [
  { id: 51, name: 'Returns', active: true },
  { id: 52, name: 'Returns', active: true },
];
const pair = (liability: number, store: number): RefundAccountMapping => ({
  liability_account_id: liability, store_account_id: store, history_status: 'completed', history_error: null,
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
const mappingsPath = '/api/v1/accounts/refund-mappings';

function serve(mappings: RefundAccountMapping[], handle?: (path: string, method: string, body: any) => Response | undefined) {
  const writes: unknown[] = [];
  spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== 'GET') writes.push([method, path, body]);
    const override = handle?.(path, method, body);
    if (override) return override;
    if (path === '/api/v1/firefly/liability-accounts' && method === 'GET') return json(liabilities);
    if (path === mappingsPath && method === 'GET') return json(mappings);
    throw new Error(`Unexpected ${method} ${path}`);
  });
  return writes;
}

afterEach(() => {
  (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
});

const select = (label: string, id: number) => fireEvent.change(
  screen.getByRole('combobox', { name: label }), { target: { value: String(id) } }
);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const option = (name: string) => screen.queryByRole('option', { name });
const search = (label: string, text: string) => fireEvent.change(
  screen.getByRole('searchbox', { name: label }), { target: { value: text } }
);

describe('refund account associations', () => {
  it('uses IDs for namesakes and never writes an association just by selecting accounts', async () => {
    const writes = serve([], (_path, method, body) => method === 'POST'
      ? json(pair(body.liability_account_id, body.store_account_id), 201) : undefined);
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('option', { name: 'Market (#12)' });
    expect(option('Market (#11)')).toBeTruthy();
    expect(option('Returns (#51)')).toBeTruthy();
    expect(option('Returns (#52)')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    select('Liability account', 52);
    select('Store expense account', 12);
    expect(writes).toEqual([]);
    click('Confirm association');
    await screen.findByText('History complete');
    expect(writes).toEqual([['POST', mappingsPath, { liability_account_id: 52, store_account_id: 12 }]]);
    expect(option('Returns (#52)')).toBeNull();
    expect(option('Market (#12)')).toBeNull();
  });

  it('narrows liability accounts by name or Firefly ID before associating', async () => {
    const writes = serve([], (path, method, body) => {
      if (path.endsWith('liability-accounts')) return json([...liabilities, { id: 61, name: 'Esselunga resi', active: true }]);
      if (method === 'POST') return json(pair(body.liability_account_id, body.store_account_id), 201);
    });
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('option', { name: 'Esselunga resi (#61)' });
    select('Liability account', 51);
    search('Search liability accounts', 'ESSE');
    expect((screen.getByRole('combobox', { name: 'Liability account' }) as HTMLSelectElement).value).toBe('');
    expect(option('Esselunga resi (#61)')).toBeTruthy();
    expect(option('Returns (#51)')).toBeNull();
    search('Search liability accounts', '52');
    expect(option('Returns (#52)')).toBeTruthy();
    expect(option('Returns (#51)')).toBeNull();
    expect(option('Esselunga resi (#61)')).toBeNull();
    search('Search liability accounts', 'missing');
    expect(screen.getByText('No available liability accounts match this search.')).toBeTruthy();
    search('Search liability accounts', 'resi');
    select('Liability account', 61);
    select('Store expense account', 13);
    click('Confirm association');
    await screen.findByText('History complete');
    expect(writes).toEqual([['POST', mappingsPath, { liability_account_id: 61, store_account_id: 13 }]]);
  });

  it('offers only free stores for correction; confirms or cancels removal from its own entry', async () => {
    const writes = serve([pair(51, 11), pair(52, 12)], (_path, method, body) => {
      if (method === 'PUT') return json(pair(51, body.store_account_id));
      if (method === 'DELETE') return new Response(null, { status: 204 });
    });
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByText(/No unassociated liability accounts/);
    search('Search stores', 'market');
    expect(screen.getByText('No available stores match this search.')).toBeTruthy();
    expect(screen.queryByText(/create the expense account/i)).toBeNull();
    const row = () => within(screen.getByRole('article', { name: 'Returns (#51)' }));
    fireEvent.click(row().getByRole('button', { name: 'Change store' }));
    expect(option('Market (#11)')).toBeNull();
    expect(option('Market (#12)')).toBeNull();
    select('Store expense account', 13);
    expect(writes).toEqual([]);
    click('Confirm change');
    await screen.findByRole('option', { name: 'Market (#11)' });
    expect(writes).toEqual([['PUT', `${mappingsPath}/51`, { store_account_id: 13 }]]);
    fireEvent.click(row().getByRole('button', { name: 'Remove' }));
    click('Cancel');
    expect(writes).toHaveLength(1);
    fireEvent.click(row().getByRole('button', { name: 'Remove' }));
    click('Confirm removal');
    await screen.findByRole('option', { name: 'Returns (#51)' });
    expect(option('Corner shop (#13)')).toBeTruthy();
    expect(option('Market (#12)')).toBeNull();
    expect(option('Returns (#52)')).toBeNull();
    expect(writes[1]).toEqual(['DELETE', `${mappingsPath}/51`, undefined]);
  });

  it('does not present a failed directory read as empty; retry recovers', async () => {
    let unavailable = true;
    serve([], path => path.endsWith('liability-accounts') && unavailable
      ? json({ detail: 'Directory unavailable' }, 502) : undefined);
    render(<RefundAccountsTab stores={[]} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Directory unavailable');
    expect(screen.queryByText(/No unassociated/)).toBeNull();
    unavailable = false;
    click('Retry');
    await screen.findByText(/No unassociated store accounts/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('re-reads a rejected create and shows the actual saved pair with retryable, incomplete history', async () => {
    const mappings: RefundAccountMapping[] = [];
    const writes = serve(mappings, (path, method) => {
      if (method !== 'POST') return;
      if (path === mappingsPath) {
        mappings.push({ ...pair(51, 11), history_status: 'failed', history_error: 'Missing page' });
        return json({ detail: 'Refund account was associated, but its history could not be completed: Missing page' }, 502);
      }
      if (path.endsWith('/51/history')) return json(pair(51, 11));
    });
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('option', { name: 'Market (#11)' });
    select('Liability account', 51);
    select('Store expense account', 11);
    click('Confirm association');
    const row = within(await screen.findByRole('article', { name: 'Returns (#51)' }));
    expect(row.getByText('History incomplete')).toBeTruthy();
    expect(row.getByText('Missing page')).toBeTruthy();
    expect(option('Market (#11)')).toBeNull();
    expect(screen.queryByText('History complete')).toBeNull();
    fireEvent.click(row.getByRole('button', { name: 'Retry history' }));
    await screen.findByText('History complete');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(writes).toHaveLength(2);
  });

  it('keeps a rejected change visible as an error without replacing the existing pair', async () => {
    serve([pair(51, 11)], (_path, method) => method === 'PUT'
      ? json({ detail: 'Store already has a refund account' }, 409) : undefined);
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('button', { name: 'Change store' });
    click('Change store');
    select('Store expense account', 13);
    click('Confirm change');
    expect((await screen.findByRole('alert')).textContent).toContain('Store already has a refund account');
    const row = within(screen.getByRole('article', { name: 'Returns (#51)' }));
    expect(row.getByText('Market (#11)')).toBeTruthy();
    expect(option('Market (#11)')).toBeNull();
  });
});

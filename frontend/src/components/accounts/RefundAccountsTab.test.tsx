import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RefundAccountsTab } from './RefundAccountsTab';
import type { RefundAccountMapping } from '../../types';

const stores = [
  { id: 11, name: 'Market', active: true },
  { id: 12, name: 'Market', active: true },
  { id: 13, name: 'Corner shop', active: true },
];
const liabilities = [
  { id: 51, name: 'Refunds Market', active: true },
  { id: 52, name: 'Refunds Market', active: true },
];
const pair = (liability: number, store: number): RefundAccountMapping => ({
  liability_account_id: liability, store_account_id: store, history_status: 'completed', history_error: null,
});
const json = (body: unknown, status = 200) => Response.json(body, { status });
const mappingsPath = '/api/v1/accounts/refund-mappings';
const proposalsPath = `${mappingsPath}/proposals`;

function serve(mappings: RefundAccountMapping[], handle?: (path: string, method: string, body: any) => Response | Promise<Response> | undefined) {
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
    if (path === proposalsPath && method === 'GET') return json([]);
    throw new Error(`Unexpected ${method} ${path}`);
  });
  return writes;
}

afterEach(() => {
  (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
});

const field = (label: string) => screen.getByRole('combobox', { name: label }) as HTMLInputElement;
const open = (label: string) => fireEvent.focus(field(label));
const type = (label: string, text: string) => fireEvent.change(field(label), { target: { value: text } });
const choose = (label: string, name: string) => {
  open(label);
  fireEvent.mouseDown(screen.getByRole('option', { name }));
};
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const option = (name: string) => screen.queryByRole('option', { name });

describe('refund account associations', () => {
  it('uses IDs for namesakes and never writes an association just by selecting accounts', async () => {
    const writes = serve([], (_path, method, body) => method === 'POST'
      ? json(pair(body.liability_account_id, body.store_account_id), 201) : undefined);
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('combobox', { name: 'Liability account' });
    open('Liability account');
    expect(option('Refunds Market (#51)')).toBeTruthy();
    expect(option('Refunds Market (#52)')).toBeTruthy();
    open('Store expense account');
    expect(option('Market (#11)')).toBeTruthy();
    expect(option('Market (#12)')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    choose('Liability account', 'Refunds Market (#52)');
    choose('Store expense account', 'Market (#12)');
    expect(field('Liability account').value).toBe('Refunds Market (#52)');
    expect(field('Store expense account').value).toBe('Market (#12)');
    expect(writes).toEqual([]);
    click('Confirm association');
    await screen.findByText('History complete');
    expect(writes).toEqual([['POST', mappingsPath, { liability_account_id: 52, store_account_id: 12 }]]);
    open('Liability account');
    expect(option('Refunds Market (#51)')).toBeTruthy();
    expect(option('Refunds Market (#52)')).toBeNull();
    open('Store expense account');
    expect(option('Market (#11)')).toBeTruthy();
    expect(option('Market (#12)')).toBeNull();
  });

  it('keeps a search typed while the first render of the loaded accounts is still finishing', async () => {
    // Recreates a slow CI host: React yields after every task, so the 0 ms timer that resumes
    // the test fires before the first render's effects run, and typing lands in between.
    const { now } = performance;
    const realSetTimeout = globalThis.setTimeout;
    let skew = 0;
    performance.now = () => now.call(performance) + (skew += 10);
    globalThis.setTimeout = ((callback: () => void, ms?: number, ...args: unknown[]) => {
      if (ms) return realSetTimeout(callback, ms, ...args);
      queueMicrotask(callback);
      return 0;
    }) as typeof setTimeout;
    try {
      serve([], path => path === proposalsPath ? json([{ liability_account_id: 51, candidates: [
        { store_account_id: 13, basis: 'name', evidence_count: 0, latest_evidence_date: null },
      ], more_candidates: 0 }]) : undefined);
      render(<RefundAccountsTab stores={stores} />);
      await screen.findByRole('combobox', { name: 'Liability account' });
      type('Liability account', '52');
    } finally {
      performance.now = now;
      globalThis.setTimeout = realSetTimeout;
    }
    expect(field('Liability account').value).toBe('52');
    expect(option('Refunds Market (#52)')).toBeTruthy();
    expect(option('Refunds Market (#51)')).toBeNull();
    // The late effects also started the suggestions request; let it land before the test ends.
    await screen.findByText('Suggested associations');
  });

  it('searches each account field by name or Firefly ID without changing the choice until one is picked', async () => {
    const writes = serve([], (path, method, body) => {
      if (path.endsWith('liability-accounts')) return json([...liabilities, { id: 61, name: 'Refund Esselunga', active: true }]);
      if (method === 'POST') return json(pair(body.liability_account_id, body.store_account_id), 201);
    });
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('combobox', { name: 'Liability account' });
    type('Liability account', 'ESSE');
    expect(option('Refund Esselunga (#61)')).toBeTruthy();
    expect(option('Refunds Market (#51)')).toBeNull();
    type('Liability account', '52');
    expect(option('Refunds Market (#52)')).toBeTruthy();
    expect(option('Refunds Market (#51)')).toBeNull();
    expect(option('Refund Esselunga (#61)')).toBeNull();
    type('Liability account', 'missing');
    expect(screen.getByText('No available liability accounts match this search.')).toBeTruthy();
    type('Liability account', 'lunga');
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Refund Esselunga (#61)' }));
    type('Liability account', 'Mar');
    fireEvent.keyDown(field('Liability account'), { key: 'Escape' });
    expect(field('Liability account').value).toBe('Refund Esselunga (#61)');
    expect(option('Refunds Market (#51)')).toBeNull();
    type('Store expense account', 'corner');
    fireEvent.keyDown(field('Store expense account'), { key: 'ArrowDown' });
    fireEvent.keyDown(field('Store expense account'), { key: 'Enter' });
    expect(field('Store expense account').value).toBe('Corner shop (#13)');
    expect(writes).toEqual([]);
    click('Confirm association');
    await screen.findByText('History complete');
    expect(writes).toEqual([['POST', mappingsPath, { liability_account_id: 61, store_account_id: 13 }]]);
  });

  it('offers only liabilities whose name starts with "Refund", in any case, but still names an existing pair', async () => {
    serve([pair(70, 13)], path => path.endsWith('liability-accounts') ? json([
      ...liabilities,
      { id: 60, name: '  refund Corner', active: true },
      { id: 61, name: 'IOU Mamma', active: true },
      { id: 62, name: 'Car loan refund', active: true },
      { id: 70, name: 'Old returns', active: true },
    ]) : undefined);
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByRole('combobox', { name: 'Liability account' });
    open('Liability account');
    expect(screen.getAllByRole('option').map(o => o.getAttribute('aria-label')))
      .toEqual(['Refunds Market (#51)', 'Refunds Market (#52)', '  refund Corner (#60)']);
    type('Liability account', 'IOU');
    expect(screen.getByText('No available liability accounts match this search.')).toBeTruthy();
    expect(screen.getByText(/Only liabilities whose name starts with "Refund"/)).toBeTruthy();
    expect(screen.getByRole('article', { name: 'Old returns (#70)' })).toBeTruthy();
  });

  it('offers only free stores for correction; confirms or cancels removal from its own entry', async () => {
    const writes = serve([pair(51, 11), pair(52, 12)], (_path, method, body) => {
      if (method === 'PUT') return json(pair(51, body.store_account_id));
      if (method === 'DELETE') return new Response(null, { status: 204 });
    });
    render(<RefundAccountsTab stores={stores} />);
    await screen.findByText(/No unassociated liability accounts/);
    expect(field('Liability account').disabled).toBe(true);
    type('Store expense account', 'market');
    expect(screen.getByText('No available stores match this search.')).toBeTruthy();
    expect(screen.queryByText(/create the expense account/i)).toBeNull();
    const row = () => within(screen.getByRole('article', { name: 'Refunds Market (#51)' }));
    fireEvent.click(row().getByRole('button', { name: 'Change store' }));
    open('Store expense account');
    expect(option('Market (#11)')).toBeNull();
    expect(option('Market (#12)')).toBeNull();
    choose('Store expense account', 'Corner shop (#13)');
    expect(writes).toEqual([]);
    click('Confirm change');
    await screen.findByText('Store changed.');
    expect(writes).toEqual([['PUT', `${mappingsPath}/51`, { store_account_id: 13 }]]);
    open('Store expense account');
    expect(option('Market (#11)')).toBeTruthy();
    fireEvent.click(row().getByRole('button', { name: 'Remove' }));
    click('Cancel');
    expect(writes).toHaveLength(1);
    fireEvent.click(row().getByRole('button', { name: 'Remove' }));
    click('Confirm removal');
    await screen.findByText('Association removed.');
    open('Liability account');
    expect(option('Refunds Market (#51)')).toBeTruthy();
    expect(option('Refunds Market (#52)')).toBeNull();
    open('Store expense account');
    expect(option('Corner shop (#13)')).toBeTruthy();
    expect(option('Market (#12)')).toBeNull();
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
    await screen.findByRole('combobox', { name: 'Liability account' });
    choose('Liability account', 'Refunds Market (#51)');
    choose('Store expense account', 'Market (#11)');
    click('Confirm association');
    const row = within(await screen.findByRole('article', { name: 'Refunds Market (#51)' }));
    expect(row.getByText('History incomplete')).toBeTruthy();
    expect(row.getByText('Missing page')).toBeTruthy();
    open('Store expense account');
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
    choose('Store expense account', 'Corner shop (#13)');
    click('Confirm change');
    expect((await screen.findByRole('alert')).textContent).toContain('Store already has a refund account');
    const row = within(screen.getByRole('article', { name: 'Refunds Market (#51)' }));
    expect(row.getByText('Market (#11)')).toBeTruthy();
    open('Store expense account');
    expect(option('Market (#11)')).toBeNull();
  });
});

describe('suggested refund associations', () => {
  const chainStores = [
    { id: 11, name: 'Market', active: true },
    { id: 12, name: 'Market', active: true },
    { id: 13, name: 'Corner shop', active: true, company_name: 'Corner Group' },
  ];
  const suggestions = () => screen.queryByRole('region', { name: 'Suggested associations' });

  it('shows why each store is suggested, confirms one with the same request as the form and stops offering that store at once', async () => {
    let proposalReads = 0;
    let releaseReload!: () => void;
    const reloadReleased = new Promise<void>(resolve => { releaseReload = resolve; });
    const writes = serve([], (path, method, body) => {
      if (path === proposalsPath) {
        proposalReads += 1;
        return proposalReads === 1 ? json([
          { liability_account_id: 51, candidates: [
            { store_account_id: 13, basis: 'evidence', evidence_count: 3, latest_evidence_date: '2026-11-20' },
            { store_account_id: 11, basis: 'name', evidence_count: 0, latest_evidence_date: null },
          ], more_candidates: 2 },
          { liability_account_id: 52, candidates: [
            { store_account_id: 13, basis: 'evidence', evidence_count: 1, latest_evidence_date: '2026-10-02' },
          ], more_candidates: 0 },
        ]) : reloadReleased.then(() => json([
          { liability_account_id: 52, candidates: [
            { store_account_id: 12, basis: 'evidence', evidence_count: 1, latest_evidence_date: '2026-09-01' },
          ], more_candidates: 0 },
        ]));
      }
      if (method === 'POST') return json(pair(body.liability_account_id, body.store_account_id), 201);
    });
    render(<RefundAccountsTab stores={chainStores} />);
    await screen.findByRole('region', { name: 'Suggested associations' });
    const section = within(suggestions()!);
    expect(section.getByText('3 returned purchases from transactions at this store, latest 20 Nov 2026')).toBeTruthy();
    expect(section.getByText('Name matches')).toBeTruthy();
    expect(section.getByText('1 returned purchase from transactions at this store, latest 2 Oct 2026')).toBeTruthy();
    expect(section.getAllByText('Chain: Corner Group')).toHaveLength(2);
    expect(section.getByText(/2 other stores also match/)).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.click(section.getByRole('button', { name: 'Confirm Refunds Market (#51) with Corner shop (#13)' }));
    await screen.findByRole('article', { name: 'Refunds Market (#51)' });
    expect(writes).toEqual([['POST', mappingsPath, { liability_account_id: 51, store_account_id: 13 }]]);
    await waitFor(() => expect(proposalReads).toBe(2));
    expect(screen.queryByRole('button', { name: /^Confirm Refunds Market \(#52\) with / })).toBeNull();
    releaseReload();
    await screen.findByRole('button', { name: 'Confirm Refunds Market (#52) with Market (#12)' });
    expect(proposalReads).toBe(2);
  });

  it('hides while a row is changed or removed, returns on cancel without a reload, and reloads after every write, even a failed one', async () => {
    let proposalReads = 0;
    const writes = serve([pair(51, 11)], (path, method) => {
      if (path === proposalsPath) {
        proposalReads += 1;
        return json([{ liability_account_id: 52, candidates: [
          { store_account_id: 13, basis: 'name', evidence_count: 0, latest_evidence_date: null },
        ], more_candidates: 0 }]);
      }
      if (method === 'POST') return json({ detail: 'Store already has a refund account' }, 409);
      if (method === 'DELETE') return new Response(null, { status: 204 });
    });
    render(<RefundAccountsTab stores={chainStores} />);
    const confirm = 'Confirm Refunds Market (#52) with Corner shop (#13)';
    await screen.findByRole('button', { name: confirm });
    const readsBeforeWrites = proposalReads;
    click('Change store');
    expect(suggestions()).toBeNull();
    click('Cancel');
    expect(screen.getByRole('button', { name: confirm })).toBeTruthy();
    click('Remove');
    expect(suggestions()).toBeNull();
    click('Cancel');
    expect(screen.getByRole('button', { name: confirm })).toBeTruthy();
    expect(proposalReads).toBe(readsBeforeWrites);
    click(confirm);
    expect((await screen.findByRole('alert')).textContent).toContain('Store already has a refund account');
    await waitFor(() => expect(proposalReads).toBe(readsBeforeWrites + 1));
    click('Remove');
    click('Confirm removal');
    await screen.findByText('Association removed.');
    await waitFor(() => expect(proposalReads).toBe(readsBeforeWrites + 2));
    expect(writes).toEqual([
      ['POST', mappingsPath, { liability_account_id: 52, store_account_id: 13 }],
      ['DELETE', `${mappingsPath}/51`, undefined],
    ]);
  });

  it('shows a failed suggestions load with Retry and keeps the rest of the tab working', async () => {
    let unavailable = true;
    serve([], path => {
      if (path !== proposalsPath) return;
      return unavailable ? json({ detail: 'Suggestions unavailable' }, 502) : json([
        { liability_account_id: 51, candidates: [
          { store_account_id: 13, basis: 'name', evidence_count: 0, latest_evidence_date: null },
        ], more_candidates: 0 },
      ]);
    });
    render(<RefundAccountsTab stores={chainStores} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Suggestions unavailable');
    choose('Liability account', 'Refunds Market (#51)');
    expect(field('Liability account').value).toBe('Refunds Market (#51)');
    unavailable = false;
    click('Retry');
    await screen.findByRole('button', { name: 'Confirm Refunds Market (#51) with Corner shop (#13)' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears a failed suggestions load once the reload after a write succeeds', async () => {
    let proposalReads = 0;
    serve([], (path, method, body) => {
      if (path === proposalsPath) {
        proposalReads += 1;
        return proposalReads === 1 ? json({ detail: 'Suggestions unavailable' }, 502) : json([
          { liability_account_id: 52, candidates: [
            { store_account_id: 13, basis: 'name', evidence_count: 0, latest_evidence_date: null },
          ], more_candidates: 0 },
        ]);
      }
      if (method === 'POST') return json(pair(body.liability_account_id, body.store_account_id), 201);
    });
    render(<RefundAccountsTab stores={chainStores} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Suggestions unavailable');
    choose('Liability account', 'Refunds Market (#51)');
    choose('Store expense account', 'Market (#11)');
    click('Confirm association');
    await screen.findByRole('button', { name: 'Confirm Refunds Market (#52) with Corner shop (#13)' });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

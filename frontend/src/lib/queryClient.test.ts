import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { dehydrate } from '@tanstack/react-query';
import {
  persistQueryClientRestore,
  persistQueryClientSave,
  type PersistedClient,
} from '@tanstack/react-query-persist-client';
import * as storage from 'idb-keyval';
import { SessionExpiredError } from '../api/client';
import {
  createAppQueryClient,
  createIdbQueryPersister,
  createTestQueryClient,
  QUERY_CACHE_DB_NAME,
  QUERY_CACHE_KEY,
  QUERY_CACHE_STORE_NAME,
} from './queryClient';
import {
  invalidateAfterSyncJobCompletion,
  queryKeys,
} from './queryKeys';

afterEach(() => {
  mock.restore();
});

describe('queryClient & queryKeys', () => {
  it('uses an isolated database name distinct from draft_receipt_file and handles undefined indexedDB', () => {
    expect(QUERY_CACHE_DB_NAME).toBe('firefly-companion-query-cache');
    expect(QUERY_CACHE_STORE_NAME).toBe('queries');
    expect(createIdbQueryPersister()).toBeNull();
  });

  it('persists only catalog metadata and keeps private reads and paused writes in memory', async () => {
    const store = storage.createStore(QUERY_CACHE_DB_NAME, QUERY_CACHE_STORE_NAME);
    const persister = createIdbQueryPersister(store)!;
    const write = spyOn(storage, 'set').mockResolvedValue(undefined);
    const client = createTestQueryClient();
    const catalog = [queryKeys.categories.all, queryKeys.tags.list(), queryKeys.implications.all];
    for (const key of catalog) client.setQueryData(key, [{ id: 1 }]);
    client.setQueryData(queryKeys.assetAccounts.all, [{ current_balance: '10.00' }]);
    client.setQueryData(queryKeys.people.all, [{ display_name: 'Example' }]);
    client.setQueryData(queryKeys.products.list({ search: 'pear' }), [{ notes: 'Example' }]);
    client.setQueryData([...queryKeys.categories.all, 'details'], [{ notes: 'Example' }]);
    const mutation = client.getMutationCache().build(client, {});
    mutation.state = { ...mutation.state, isPaused: true, status: 'pending', variables: { amount: 10 } };

    await persistQueryClientSave({ queryClient: client, persister });
    const snapshot: PersistedClient = write.mock.calls[0][1];
    expect(snapshot.clientState.queries.map(({ queryKey }) => queryKey)).toEqual(catalog);
    expect(snapshot.clientState.mutations).toEqual([]);
    expect(client.getQueryData(queryKeys.assetAccounts.all)).toEqual([{ current_balance: '10.00' }]);

    spyOn(storage, 'get').mockResolvedValue(snapshot);
    const next = createTestQueryClient();
    await persistQueryClientRestore({ queryClient: next, persister });
    expect(next.getQueryData(queryKeys.categories.all)).toEqual([{ id: 1 }]);
    expect(next.getQueryData(queryKeys.assetAccounts.all)).toBeUndefined();
  });

  it('discards an older mixed snapshot before restoring it without deleting the receipt attachment', async () => {
    const store = storage.createStore(QUERY_CACHE_DB_NAME, QUERY_CACHE_STORE_NAME);
    const persister = createIdbQueryPersister(store)!;
    const old = createTestQueryClient();
    old.setQueryData(queryKeys.assetAccounts.all, [{ current_balance: '10.00' }]);
    old.setQueryData(queryKeys.categories.all, [{ id: 1 }]);
    spyOn(storage, 'get').mockResolvedValue({
      buster: '', timestamp: Date.now(), clientState: dehydrate(old),
    });
    const remove = spyOn(storage, 'del').mockResolvedValue(undefined);
    const client = createTestQueryClient();
    await persistQueryClientRestore({ queryClient: client, persister });
    expect(client.getQueryData(queryKeys.assetAccounts.all)).toBeUndefined();
    expect(remove.mock.calls).toEqual([[QUERY_CACHE_KEY, store]]);
  });

  it('skips retries on SessionExpiredError and keeps mutation retry at 0', () => {
    const client = createAppQueryClient();
    const retryFn = client.getDefaultOptions().queries?.retry;
    expect(typeof retryFn).toBe('function');
    if (typeof retryFn === 'function') {
      expect(retryFn(0, new SessionExpiredError())).toBe(false);
      expect(retryFn(0, new Error('temporary network'))).toBe(true);
      expect(retryFn(1, new Error('temporary network'))).toBe(false);
    }
    expect(client.getDefaultOptions().mutations?.retry).toBe(0);
  });

  it('createTestQueryClient disables retries and window focus refetches', () => {
    const client = createTestQueryClient();
    expect(client.getDefaultOptions().queries?.retry).toBe(false);
    expect(client.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false);
    expect(client.getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('invalidateAfterSyncJobCompletion invalidates all documented sync target keys', async () => {
    const client = createTestQueryClient();
    const invalidateSpy = spyOn(client, 'invalidateQueries');

    await invalidateAfterSyncJobCompletion(client);

    const keys = invalidateSpy.mock.calls.map(([opts]) => JSON.stringify(opts?.queryKey));
    expect(keys).toContain(JSON.stringify(queryKeys.products.all));
    expect(keys).toContain(JSON.stringify(queryKeys.backlog.all));
    expect(keys).toContain(JSON.stringify(queryKeys.syncStatus.all));
    expect(keys).toContain(JSON.stringify(queryKeys.prices.summaries));
    expect(keys).toContain(JSON.stringify(queryKeys.analytics.tagAnalytics));
    expect(keys).toContain(JSON.stringify(queryKeys.syncJobs.all));
  });
});

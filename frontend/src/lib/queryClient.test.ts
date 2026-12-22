import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SessionExpiredError } from '../api/client';
import {
  createAppQueryClient,
  createIdbQueryPersister,
  createTestQueryClient,
  QUERY_CACHE_DB_NAME,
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

import React, { useMemo } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  PersistQueryClientProvider,
  type PersistedClient,
  type Persister,
} from '@tanstack/react-query-persist-client';
import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import { SessionExpiredError } from '../api/client';
import { APP_VERSION } from '../version';

export const DEFAULT_STALE_TIME_MS = 60_000;
export const TWENTY_FOUR_HOURS_MS = 1000 * 60 * 60 * 24;
export const QUERY_CACHE_DB_NAME = 'firefly-companion-query-cache';
export const QUERY_CACHE_STORE_NAME = 'queries';
export const QUERY_CACHE_KEY = 'tanstack-query-client';

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: DEFAULT_STALE_TIME_MS,
        gcTime: TWENTY_FOUR_HOURS_MS,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) =>
          !(error instanceof SessionExpiredError) && failureCount < 1,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: DEFAULT_STALE_TIME_MS,
        gcTime: Infinity,
        refetchOnWindowFocus: false,
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

// Custom IndexedDB persister isolated from ReceiptWorkbenchContext's default 'draft_receipt_file' store.
// Source: https://tanstack.com/query/latest/docs/framework/react/plugins/persistQueryClient
export function createIdbQueryPersister(customStore?: UseStore): Persister | null {
  if (!customStore && typeof indexedDB === 'undefined') {
    return null;
  }
  const store =
    customStore ?? createStore(QUERY_CACHE_DB_NAME, QUERY_CACHE_STORE_NAME);

  return {
    persistClient: async (client: PersistedClient) => {
      try {
        await set(QUERY_CACHE_KEY, client, store);
      } catch {
        // Ignore IndexedDB quota/privacy-mode errors; in-memory cache remains active.
      }
    },
    restoreClient: async () => {
      try {
        return await get<PersistedClient>(QUERY_CACHE_KEY, store);
      } catch {
        return undefined;
      }
    },
    removeClient: async () => {
      try {
        await del(QUERY_CACHE_KEY, store);
      } catch {
        // Ignore cleanup failures.
      }
    },
  };
}

export interface AppQueryProviderProps {
  client: QueryClient;
  disablePersistence?: boolean;
  children: React.ReactNode;
}

export const AppQueryProvider: React.FC<AppQueryProviderProps> = ({
  client,
  disablePersistence = false,
  children,
}) => {
  const persister = useMemo(
    () => (disablePersistence ? null : createIdbQueryPersister()),
    [disablePersistence]
  );

  if (!persister) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  return (
    <PersistQueryClientProvider
      client={client}
      persistOptions={{
        persister,
        maxAge: TWENTY_FOUR_HOURS_MS,
        buster: APP_VERSION,
      }}
    >
      {children}
    </PersistQueryClientProvider>
  );
};

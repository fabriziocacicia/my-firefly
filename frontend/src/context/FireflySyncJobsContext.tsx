import React, { createContext, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useFireflySyncJobsState,
  type UseFireflySyncJobsResult,
} from '../hooks/useFireflySyncJobs';
import { invalidateAfterSyncJobCompletion } from '../lib/queryKeys';

export type SyncJobsListener = (isFinalUpdate: boolean) => void | Promise<void>;

export interface FireflySyncJobsContextValue extends UseFireflySyncJobsResult {
  subscribe: (listener: SyncJobsListener) => () => void;
}

export const FireflySyncJobsContext = createContext<FireflySyncJobsContextValue | null>(
  null
);

export const FireflySyncJobsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const queryClient = useQueryClient();
  const listenersRef = useRef(new Set<SyncJobsListener>());

  const subscribe = useCallback((listener: SyncJobsListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const handleJobsChanged = useCallback(
    async (isFinalUpdate: boolean) => {
      if (isFinalUpdate) {
        await invalidateAfterSyncJobCompletion(queryClient);
      }
      await Promise.allSettled(
        Array.from(listenersRef.current).map((fn) => Promise.resolve(fn(isFinalUpdate)))
      );
    },
    [queryClient]
  );

  // Call the internal state hook directly so unit tests spying on useFireflySyncJobs
  // only affect page consumers (e.g., CatalogPage in App.test.tsx) instead of the root provider.
  const state = useFireflySyncJobsState({ onJobsChanged: handleJobsChanged });

  return (
    <FireflySyncJobsContext.Provider value={{ ...state, subscribe }}>
      {children}
    </FireflySyncJobsContext.Provider>
  );
};

import React, { useMemo } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { RouterHistory } from '@tanstack/react-router';
import { DevEnvironmentProvider } from './context/DevEnvironmentContext';
import { FireflySyncJobsProvider } from './context/FireflySyncJobsContext';
import { ReceiptWorkbenchProvider } from './context/ReceiptWorkbenchContext';
import {
  AppQueryProvider,
  createAppQueryClient,
  createTestQueryClient,
} from './lib/queryClient';
import { AppFooter, AppRouter } from './router';

export { AppFooter };

export interface AppProps {
  history?: RouterHistory;
  queryClient?: QueryClient;
  disablePersistence?: boolean;
}

export const App: React.FC<AppProps> = ({
  history,
  queryClient,
  disablePersistence,
}) => {
  const isHappyDom =
    typeof window !== 'undefined' && window.location.protocol === 'about:';

  const resolvedClient = useMemo(
    () =>
      queryClient ?? (isHappyDom ? createTestQueryClient() : createAppQueryClient()),
    [queryClient, isHappyDom]
  );

  return (
    <AppQueryProvider
      client={resolvedClient}
      disablePersistence={disablePersistence ?? isHappyDom}
    >
      <DevEnvironmentProvider>
        <FireflySyncJobsProvider>
          <ReceiptWorkbenchProvider>
            <AppRouter history={history} />
          </ReceiptWorkbenchProvider>
        </FireflySyncJobsProvider>
      </DevEnvironmentProvider>
    </AppQueryProvider>
  );
};

export default App;

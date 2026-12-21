import React, { lazy, Suspense, useState } from 'react';
import { Navbar } from './components/Navbar';
import { ReceiptWorkbenchProvider } from './context/ReceiptWorkbenchContext';
import { ReceiptWorkbenchPage } from './pages/ReceiptWorkbenchPage';
import { MusicOrdersPage } from './pages/MusicOrdersPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { AppTab } from './types';
import { APP_VERSION } from './version';

const AccountsAndChainsPage = lazy(() =>
  import('./pages/AccountsAndChainsPage').then(page => ({ default: page.AccountsAndChainsPage }))
);
const CatalogPage = lazy(() =>
  import('./pages/CatalogPage').then(page => ({ default: page.CatalogPage }))
);

class LazyPageBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alert" className="px-4 py-12 text-center text-sm text-rose-800">
          <p>Unable to load this page. Reload the app and open the page again.</p>
          <button
            type="button"
            className="mt-3 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700"
            onClick={() => window.location.reload()}
          >
            Reload app
          </button>
        </div>
      );
    }

    return (
      <Suspense
        fallback={
          <p role="status" className="py-12 text-center text-sm text-slate-600">Loading page...</p>
        }
      >
        {this.props.children}
      </Suspense>
    );
  }
}

export const AppFooter: React.FC<{ version?: string }> = ({ version = APP_VERSION }) => (
  <footer className="border-t border-slate-200 py-6 bg-white text-center text-xs text-slate-500">
    Firefly III Companion Hub v{version} • Local Database: SQLite • API: FastAPI & Python 3
  </footer>
);

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AppTab>('workbench');

  return (
    <ReceiptWorkbenchProvider>
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <Navbar activeTab={activeTab} onTabChange={setActiveTab} />
        <main className="flex-1">
          <LazyPageBoundary key={activeTab}>
            {(activeTab === 'accounts-and-chains' || activeTab === 'stores') && <AccountsAndChainsPage />}
            {activeTab === 'catalog' && <CatalogPage />}
          </LazyPageBoundary>
          {activeTab === 'workbench' && <ReceiptWorkbenchPage />}
          {activeTab === 'workflows' && <WorkflowsPage />}
          {activeTab === 'music-orders' && (
            <MusicOrdersPage onNavigateToAccounts={() => setActiveTab('accounts-and-chains')} />
          )}
        </main>
        <AppFooter />
      </div>
    </ReceiptWorkbenchProvider>
  );
}

export default App;

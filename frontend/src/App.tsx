import React, { lazy, useState } from 'react';
import { Navbar } from './components/Navbar';
import { LazyPageBoundary } from './components/common/LazyPageBoundary';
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
          {/* key remounts the boundary on every tab change, clearing a previous load error so it never shows on other pages. */}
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

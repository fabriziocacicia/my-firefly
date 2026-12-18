import React, { useState } from 'react';
import { DevEnvironmentBanner } from './components/DevEnvironmentBanner';
import { Navbar } from './components/Navbar';
import { ReceiptWorkbenchProvider } from './context/ReceiptWorkbenchContext';
import { CatalogPage } from './pages/CatalogPage';
import { ReceiptWorkbenchPage } from './pages/ReceiptWorkbenchPage';
import { AccountsAndChainsPage } from './pages/AccountsAndChainsPage';
import { MusicOrdersPage } from './pages/MusicOrdersPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
import { AppTab } from './types';
import { APP_VERSION } from './version';

export const AppFooter: React.FC<{ version?: string }> = ({ version = APP_VERSION }) => (
  <footer className="border-t border-slate-200 py-6 bg-white text-center text-xs text-slate-400">
    Firefly III Companion Hub v{version} • Local Database: SQLite • API: FastAPI & Python 3
  </footer>
);

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AppTab>('workbench');

  return (
    <ReceiptWorkbenchProvider>
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <div className="sticky top-0 z-50">
          <DevEnvironmentBanner />
          <Navbar activeTab={activeTab} onTabChange={setActiveTab} />
        </div>
        <main className="flex-1">
          {(activeTab === 'accounts-and-chains' || activeTab === 'stores') && <AccountsAndChainsPage />}
          {activeTab === 'catalog' && <CatalogPage />}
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

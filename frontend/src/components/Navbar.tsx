import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useDevEnvironment } from '../hooks/useDevEnvironment';
import { AppTab } from '../types';
import {
  Store,
  Tag,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  ShoppingCart,
  Receipt,
  Music,
  FlaskConical,
} from 'lucide-react';
import { DevFireflyControl, FireflyConnectionStatus } from './DevFireflyControl';

interface NavbarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
}

export const Navbar: React.FC<NavbarProps> = ({ activeTab, onTabChange }) => {
  const [status, setStatus] = useState<FireflyConnectionStatus | null>(null);
  const {
    isDev,
    writesEnabled,
    autoRelockMinutes,
    remainingSeconds,
    isSubmitting,
    error,
    clearError,
    toggleWrites,
  } = useDevEnvironment();

  useEffect(() => {
    api.firefly
      .getStatus()
      .then((res) => setStatus({ connected: res.connected, version: res.version }))
      .catch(() => setStatus({ connected: false }));
  }, []);

  const headerClass = !isDev
    ? 'bg-white border-b border-slate-200 sticky top-0 z-50'
    : writesEnabled
      ? 'bg-white border-t-[3px] border-t-rose-500 border-b border-rose-200 sticky top-0 z-50'
      : 'bg-white border-t-[3px] border-t-amber-400 border-b border-amber-200/80 sticky top-0 z-50';

  const brandIconClass = !isDev
    ? 'w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-blue-500/20'
    : writesEnabled
      ? 'relative w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-rose-500 to-rose-600 flex items-center justify-center text-white shadow-md shadow-rose-500/20'
      : 'relative w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-md shadow-amber-500/20';

  const activeTabClass = isDev
    ? 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200/80 font-semibold'
    : 'bg-blue-50 text-blue-700 font-semibold';

  const isAccountsActive = activeTab === 'accounts-and-chains' || activeTab === 'stores';
  const navButtonBaseClass =
    'flex items-center px-2.5 sm:px-3 py-2 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset';
  const navFocusRingClass = isDev ? 'focus-visible:ring-amber-700' : 'focus-visible:ring-blue-600';
  const inactiveTabClass = 'text-slate-600 hover:text-slate-900 hover:bg-slate-50';

  return (
    <header className={headerClass}>
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16 gap-2">
          <div className="flex items-center space-x-2.5 shrink-0">
            <div className={brandIconClass}>
              {isDev ? (
                <>
                  <FlaskConical className="w-5 h-5" aria-hidden="true" />
                  <span
                    aria-hidden="true"
                    className={`md:hidden absolute -bottom-1 -right-1 text-[9px] font-bold leading-none px-1 py-0.5 rounded ring-1 ring-white ${
                      writesEnabled ? 'bg-rose-700 text-white' : 'bg-amber-950 text-amber-100'
                    }`}
                  >
                    DEV
                  </span>
                </>
              ) : (
                <ShoppingCart className="w-5 h-5" aria-hidden="true" />
              )}
            </div>
            <div className="hidden md:flex items-center">
              <span className="font-bold text-lg text-slate-900 tracking-tight">Firefly Hub</span>
              {!isDev ? (
                <span className="ml-2 text-xs font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                  Companion
                </span>
              ) : (
                <span
                  className={`ml-2 text-xs font-bold tracking-wide px-2 py-0.5 rounded-full border ${
                    writesEnabled
                      ? 'bg-rose-100 text-rose-800 border-rose-300/80'
                      : 'bg-amber-100 text-amber-900 border-amber-300/80'
                  }`}
                >
                  DEV
                </span>
              )}
            </div>
          </div>

          <nav
            aria-label="Main navigation"
            className="flex items-center space-x-1 sm:space-x-2 overflow-x-auto scroll-px-1 no-scrollbar py-1 px-1"
            onFocus={(event) => {
              if (event.target.matches(':focus-visible')) {
                event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              }
            }}
          >
            <button
              type="button"
              aria-current={isAccountsActive ? 'page' : undefined}
              onClick={() => onTabChange('accounts-and-chains')}
              className={`${navButtonBaseClass} ${navFocusRingClass} ${
                isAccountsActive ? activeTabClass : inactiveTabClass
              }`}
            >
              <Store className="w-4 h-4 mr-1 sm:mr-1.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Accounts</span>
              <span className="hidden sm:inline">Accounts & Chains</span>
            </button>

            <button
              type="button"
              aria-current={activeTab === 'catalog' ? 'page' : undefined}
              onClick={() => onTabChange('catalog')}
              className={`${navButtonBaseClass} ${navFocusRingClass} ${
                activeTab === 'catalog' ? activeTabClass : inactiveTabClass
              }`}
            >
              <Tag className="w-4 h-4 mr-1 sm:mr-1.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Catalog</span>
              <span className="hidden sm:inline">Products & Prices</span>
            </button>

            <button
              type="button"
              aria-current={activeTab === 'workbench' ? 'page' : undefined}
              onClick={() => onTabChange('workbench')}
              className={`${navButtonBaseClass} ${navFocusRingClass} ${
                activeTab === 'workbench' ? activeTabClass : inactiveTabClass
              }`}
            >
              <Receipt className="w-4 h-4 mr-1 sm:mr-1.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Workbench</span>
              <span className="hidden sm:inline">Receipt Workbench</span>
            </button>

            <button
              type="button"
              aria-current={activeTab === 'workflows' ? 'page' : undefined}
              onClick={() => onTabChange('workflows')}
              className={`${navButtonBaseClass} ${navFocusRingClass} ${
                activeTab === 'workflows' ? activeTabClass : inactiveTabClass
              }`}
            >
              <Sparkles className="w-4 h-4 mr-1 sm:mr-1.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Workflows</span>
              <span className="hidden sm:inline">Quick Workflows</span>
            </button>

            <button
              type="button"
              aria-current={activeTab === 'music-orders' ? 'page' : undefined}
              onClick={() => onTabChange('music-orders')}
              className={`${navButtonBaseClass} focus-visible:ring-rose-600 ${
                activeTab === 'music-orders'
                  ? 'bg-rose-50 text-rose-700 font-semibold'
                  : inactiveTabClass
              }`}
            >
              <Music className="w-4 h-4 mr-1 sm:mr-1.5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Music</span>
              <span className="hidden sm:inline">Music Orders</span>
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {isDev ? (
              <DevFireflyControl
                fireflyStatus={status}
                writesEnabled={writesEnabled}
                autoRelockMinutes={autoRelockMinutes}
                remainingSeconds={remainingSeconds}
                isSubmitting={isSubmitting}
                error={error}
                onClearError={clearError}
                onToggleWrites={toggleWrites}
              />
            ) : status ? (
              status.connected ? (
                <div className="flex items-center space-x-1.5 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200/80 px-2 sm:px-2.5 py-1 rounded-full">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="font-medium hidden lg:inline">
                    Firefly {status.version || 'Connected'}
                  </span>
                  <span className="font-medium lg:hidden">
                    <span className="sr-only">
                      {status.version ? `Firefly connected, version ${status.version}` : 'Firefly connected'}
                    </span>
                    <span aria-hidden="true">{status.version || 'Live'}</span>
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs text-rose-700 bg-rose-50 border border-rose-200/80 px-2 sm:px-2.5 py-1 rounded-full">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                  <span className="font-medium sr-only sm:not-sr-only">Firefly Offline</span>
                </div>
              )
            ) : (
              <span className="text-xs text-slate-500">...</span>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};

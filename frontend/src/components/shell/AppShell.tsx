import React, { useContext, useEffect, useRef, useState } from 'react';
import { Tooltip } from '@base-ui/react/tooltip';
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  MoreHorizontal,
  Music,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  ShoppingCart,
  Sparkles,
  Store,
  Tag,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client';
import { FireflySyncJobsContext } from '../../context/FireflySyncJobsContext';
import { hasDismissibleFinishedJobs } from '../../hooks/syncJobVisibility';
import { useDevEnvironment } from '../../hooks/useDevEnvironment';
import {
  useIsMobileShell,
  useIsWideDesktop,
  useVirtualKeyboardOpen,
} from '../../lib/viewport';
import type { AppTab } from '../../types';
import { DevFireflyControl, type FireflyConnectionStatus } from '../DevFireflyControl';
import { SyncHistoryDrawer } from '../catalog/SyncHistoryDrawer';
import { MobileMoreDrawer } from './MobileMoreDrawer';

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'firefly_sidebar_collapsed';

function readStoredSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeStoredSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    // Ignore storage write failures (e.g. private browsing restrictions).
  }
}

export interface AppShellProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}

interface ProdStatusPillProps {
  status: FireflyConnectionStatus | null;
  collapsed: boolean;
}

const ProdStatusPill: React.FC<ProdStatusPillProps> = ({ status, collapsed }) => {
  if (!status) {
    return (
      <div className={collapsed ? 'flex justify-center' : 'flex px-2.5 py-1.5'}>
        <span className="text-xs text-slate-500">...</span>
      </div>
    );
  }

  if (status.connected) {
    const label = `Firefly ${status.version || 'Connected'}`;
    return (
      <div
        className={`flex items-center text-xs text-emerald-700 bg-emerald-50 border border-emerald-200/80 rounded-full ${
          collapsed
            ? 'w-10 h-10 justify-center mx-auto p-0'
            : 'gap-1.5 px-2.5 py-1.5 w-full'
        }`}
      >
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
        <span className={collapsed ? 'sr-only' : 'font-medium truncate'}>{label}</span>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center text-xs text-rose-700 bg-rose-50 border border-rose-200/80 rounded-full ${
        collapsed
          ? 'w-10 h-10 justify-center mx-auto p-0'
          : 'gap-1.5 px-2.5 py-1.5 w-full'
      }`}
    >
      <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
      <span className={collapsed ? 'sr-only' : 'font-medium sr-only sm:not-sr-only truncate'}>
        Firefly Offline
      </span>
    </div>
  );
};

interface NavItemConfig {
  tab: AppTab;
  label: string;
  icon: React.FC<{ className?: string; 'aria-hidden'?: boolean }>;
  isRose?: boolean;
  isActive: (activeTab: AppTab) => boolean;
}

const DESKTOP_NAV_ITEMS: NavItemConfig[] = [
  {
    tab: 'al-volo',
    label: 'Al Volo',
    icon: Zap,
    isActive: (t) => t === 'al-volo',
  },
  {
    tab: 'workbench',
    label: 'Receipt Workbench',
    icon: Receipt,
    isActive: (t) => t === 'workbench',
  },
  {
    tab: 'catalog',
    label: 'Products & Prices',
    icon: Tag,
    isActive: (t) => t === 'catalog',
  },
  {
    tab: 'accounts-and-chains',
    label: 'Accounts & Chains',
    icon: Store,
    isActive: (t) => t === 'accounts-and-chains' || t === 'stores',
  },
  {
    tab: 'workflows',
    label: 'Quick Workflows',
    icon: Sparkles,
    isActive: (t) => t === 'workflows',
  },
  {
    tab: 'music-orders',
    label: 'Music Orders',
    icon: Music,
    isRose: true,
    isActive: (t) => t === 'music-orders',
  },
];

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  onTabChange,
  children,
  footer,
}) => {
  const [status, setStatus] = useState<FireflyConnectionStatus | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readStoredSidebarCollapsed()
  );
  const [mobileDrawer, setMobileDrawer] = useState<'more' | 'sync' | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);

  const isMobileShell = useIsMobileShell();
  const isWideDesktop = useIsWideDesktop();
  const isKeyboardOpen = useVirtualKeyboardOpen(isMobileShell);
  const effectiveCollapsed = !isWideDesktop || sidebarCollapsed;

  useEffect(() => {
    if (!isMobileShell) setMobileDrawer(null);
  }, [isMobileShell]);

  // Read context directly instead of calling useFireflySyncJobs() so unit tests spying
  // on useFireflySyncJobs only throw inside CatalogPage (see App.test.tsx).
  const syncJobsContext = useContext(FireflySyncJobsContext);
  const syncJobs = syncJobsContext?.jobs ?? [];
  const activeSyncCount = syncJobsContext?.activeJobs.length ?? 0;
  const errorSyncCount = syncJobsContext?.unacknowledgedErrorCount ?? 0;
  const badgeCount = errorSyncCount || activeSyncCount;
  const syncBadge = badgeCount > 0 && (
    <span
      className={`min-w-4 rounded-full px-1 text-center text-[10px] leading-4 font-bold text-white ring-1 ring-white ${
        isMobileShell || effectiveCollapsed ? 'absolute -top-2 -right-3' : 'ml-auto shrink-0'
      } ${
        errorSyncCount ? 'bg-rose-700' : 'bg-blue-700'
      }`}
    >
      {badgeCount}
      <span className="sr-only">
        {errorSyncCount ? ` sync error${errorSyncCount === 1 ? '' : 's'}` : ' sync active'}
      </span>
    </span>
  );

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

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeStoredSidebarCollapsed(next);
      return next;
    });
  };

  const brandIconClass = !isDev
    ? 'w-9 h-9 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-blue-500/20 shrink-0'
    : writesEnabled
      ? 'relative w-9 h-9 rounded-xl bg-gradient-to-tr from-rose-500 to-rose-600 flex items-center justify-center text-white shadow-md shadow-rose-500/20 shrink-0'
      : 'relative w-9 h-9 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-md shadow-amber-500/20 shrink-0';

  const activeTabClass = isDev
    ? 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200/80 font-semibold'
    : 'bg-blue-50 text-blue-700 font-semibold';

  const navFocusRingClass = isDev
    ? 'focus-visible:ring-amber-700'
    : 'focus-visible:ring-blue-600';

  const devAccentTopClass = !isDev
    ? ''
    : writesEnabled
      ? 'border-t-[3px] border-t-rose-500'
      : 'border-t-[3px] border-t-amber-400';

  const devBorderClass = !isDev
    ? 'border-slate-200'
    : writesEnabled
      ? 'border-rose-200'
      : 'border-amber-200/80';

  if (isMobileShell) {
    const isAccountsActive = activeTab === 'accounts-and-chains' || activeTab === 'stores';
    const isMoreActive =
      activeTab === 'workbench' ||
      activeTab === 'workflows' ||
      activeTab === 'music-orders';

    const mobileTabBase =
      'flex flex-col items-center justify-center gap-0.5 min-h-[48px] px-2 py-1.5 rounded-xl text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset';

    const mobileActiveColor = isDev ? 'text-amber-900 bg-amber-50/90 font-semibold' : 'text-blue-700 bg-blue-50/80 font-semibold';
    const mobileInactiveColor = 'text-slate-600 hover:text-slate-900';

    return (
      <div className="min-h-dvh flex flex-col bg-slate-50">
        {isDev && (
          <header
            className={`sticky top-0 z-40 bg-white border-b ${devAccentTopClass} ${devBorderClass} pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))] pb-2`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className={brandIconClass}>
                  <FlaskConical className="w-4 h-4" aria-hidden="true" />
                </div>
                <span className="font-bold text-sm text-slate-900 tracking-tight truncate">
                  Firefly Hub
                </span>
                <span
                  className={`text-[11px] font-bold tracking-wide px-1.5 py-0.5 rounded-full border shrink-0 ${
                    writesEnabled
                      ? 'bg-rose-100 text-rose-800 border-rose-300/80'
                      : 'bg-amber-100 text-amber-900 border-amber-300/80'
                  }`}
                >
                  DEV
                </span>
              </div>

              <div className="shrink-0">
                <DevFireflyControl
                  fireflyStatus={status}
                  writesEnabled={writesEnabled}
                  autoRelockMinutes={autoRelockMinutes}
                  remainingSeconds={remainingSeconds}
                  isSubmitting={isSubmitting}
                  error={error}
                  onClearError={clearError}
                  onToggleWrites={toggleWrites}
                  side="bottom"
                  align="end"
                />
              </div>
            </div>
          </header>
        )}

        <div
          className={`flex-1 flex flex-col min-w-0 pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${
            isDev ? '' : 'pt-[env(safe-area-inset-top)]'
          } ${
            isKeyboardOpen ? '' : 'pb-[calc(4rem+env(safe-area-inset-bottom))]'
          }`}
        >
          {children}
          {footer}
        </div>

        {!isKeyboardOpen && (
          <nav
            aria-label="Main navigation"
            className={`fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t ${devBorderClass} pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] shadow-[0_-1px_10px_rgba(15,23,42,0.06)]`}
          >
            <div className="grid grid-cols-4 gap-1 max-w-lg mx-auto">
              <button
                type="button"
                aria-current={activeTab === 'al-volo' ? 'page' : undefined}
                onClick={() => onTabChange('al-volo')}
                className={`${mobileTabBase} ${navFocusRingClass} ${
                  activeTab === 'al-volo' ? mobileActiveColor : mobileInactiveColor
                }`}
              >
                <Zap className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>Al Volo</span>
              </button>

              <button
                type="button"
                aria-current={activeTab === 'catalog' ? 'page' : undefined}
                onClick={() => onTabChange('catalog')}
                className={`${mobileTabBase} ${navFocusRingClass} ${
                  activeTab === 'catalog' ? mobileActiveColor : mobileInactiveColor
                }`}
              >
                <Tag className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>Catalogo</span>
              </button>

              <button
                type="button"
                aria-current={isAccountsActive ? 'page' : undefined}
                onClick={() => onTabChange('accounts-and-chains')}
                className={`${mobileTabBase} ${navFocusRingClass} ${
                  isAccountsActive ? mobileActiveColor : mobileInactiveColor
                }`}
              >
                <Store className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>Conti</span>
              </button>

              <button
                ref={moreTriggerRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={mobileDrawer === 'more'}
                onClick={() => setMobileDrawer('more')}
                className={`relative ${mobileTabBase} ${navFocusRingClass} ${
                  isMoreActive ? mobileActiveColor : mobileInactiveColor
                }`}
              >
                <span className="relative flex items-center justify-center">
                  <MoreHorizontal className="w-5 h-5 shrink-0" aria-hidden="true" />
                  {syncBadge}
                </span>
                <span>Altro</span>
              </button>
            </div>
          </nav>
        )}

        <MobileMoreDrawer
          open={mobileDrawer === 'more'}
          onOpenChange={(open) => setMobileDrawer(open ? 'more' : null)}
          activeTab={activeTab}
          onSelectTab={onTabChange}
          onOpenSyncHistory={() => setMobileDrawer('sync')}
          activeSyncCount={activeSyncCount}
          errorSyncCount={errorSyncCount}
          fireflyStatus={status}
          isDev={isDev}
          writesEnabled={writesEnabled}
        />

        <SyncHistoryDrawer
          isOpen={mobileDrawer === 'sync'}
          onClose={() => setMobileDrawer(null)}
          triggerRef={moreTriggerRef}
          liveJobs={syncJobs}
          hasDismissibleBanners={hasDismissibleFinishedJobs(syncJobs)}
          isDismissingAll={syncJobsContext?.isDismissingAll ?? false}
          onDismissAll={() => syncJobsContext?.dismissAllJobs()}
        />
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex bg-slate-50">
      <aside
        aria-label="Sidebar"
        className={`sticky top-0 h-dvh shrink-0 flex flex-col bg-white border-r transition-[width] duration-150 motion-reduce:transition-none ${devBorderClass} ${
          effectiveCollapsed ? 'w-16' : 'w-[220px]'
        }`}
      >
        <header
          role="banner"
          className={`flex flex-col border-b ${devAccentTopClass} ${devBorderClass} ${
            effectiveCollapsed ? 'items-center px-2 py-3 gap-2' : 'px-3 py-3.5 gap-2'
          }`}
        >
          <div className={`flex items-center ${effectiveCollapsed ? 'justify-center' : 'gap-2.5 min-w-0'}`}>
            <div className={brandIconClass}>
              {isDev ? (
                <>
                  <FlaskConical className="w-5 h-5" aria-hidden="true" />
                  {effectiveCollapsed && (
                    <span
                      aria-hidden="true"
                      className={`absolute -bottom-1 -right-1 text-[9px] font-bold leading-none px-1 py-0.5 rounded ring-1 ring-white ${
                        writesEnabled ? 'bg-rose-700 text-white' : 'bg-amber-950 text-amber-100'
                      }`}
                    >
                      DEV
                    </span>
                  )}
                </>
              ) : (
                <ShoppingCart className="w-5 h-5" aria-hidden="true" />
              )}
            </div>

            <div className={effectiveCollapsed ? 'sr-only' : 'flex flex-col min-w-0'}>
              <span className="font-bold text-sm text-slate-900 tracking-tight truncate">
                Firefly Hub
              </span>
              {!isDev ? (
                <span className="self-start mt-0.5 text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 leading-none">
                  Companion
                </span>
              ) : (
                <span
                  className={`self-start mt-0.5 text-[11px] font-bold tracking-wide px-1.5 py-0.5 rounded-full border leading-none ${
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

          {isWideDesktop && (
            <button
              type="button"
              onClick={handleToggleSidebar}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className={`inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${navFocusRingClass} ${
                effectiveCollapsed ? 'w-9 h-8' : 'w-full gap-1.5 px-2 py-1 text-xs font-medium'
              }`}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <>
                  <PanelLeftClose className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">Collapse</span>
                </>
              )}
            </button>
          )}
        </header>

        <Tooltip.Provider delay={250}>
          <nav
            aria-label="Main navigation"
            className="flex-1 overflow-y-auto px-2 py-3 space-y-1"
          >
            {DESKTOP_NAV_ITEMS.map(({ tab, label, icon: Icon, isRose, isActive }) => {
              const active = isActive(activeTab);
              const colorClass = active
                ? isRose
                  ? 'bg-rose-50 text-rose-700 font-semibold'
                  : activeTabClass
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50';
              const ringClass = isRose ? 'focus-visible:ring-rose-600' : navFocusRingClass;

              return (
                <Tooltip.Root key={tab} disabled={!effectiveCollapsed}>
                  <Tooltip.Trigger
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => onTabChange(tab)}
                    className={`w-full flex items-center rounded-lg text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${ringClass} ${colorClass} ${
                      effectiveCollapsed ? 'justify-center h-10 px-0' : 'gap-2.5 px-2.5 py-2'
                    }`}
                  >
                    <span className="relative shrink-0">
                      <Icon className="w-4 h-4" aria-hidden />
                      {tab === 'catalog' && effectiveCollapsed && syncBadge}
                    </span>
                    <span className={effectiveCollapsed ? 'sr-only' : 'truncate'}>{label}</span>
                    {tab === 'catalog' && !effectiveCollapsed && syncBadge}
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner side="right" sideOffset={8} className="z-[60]">
                      <Tooltip.Popup className="rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shadow-md">
                        {label}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              );
            })}
          </nav>
        </Tooltip.Provider>

        <div className={`border-t ${devBorderClass} p-2.5 shrink-0`}>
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
              compact={effectiveCollapsed}
              side="right"
              align="end"
            />
          ) : (
            <ProdStatusPill status={status} collapsed={effectiveCollapsed} />
          )}
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        {children}
        {footer}
      </div>
    </div>
  );
};

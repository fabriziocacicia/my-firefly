import React from 'react';
import { Drawer } from '@base-ui/react/drawer';
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  History,
  Music,
  Receipt,
  Sparkles,
  X,
} from 'lucide-react';
import type { AppTab } from '../../types';
import type { FireflyConnectionStatus } from '../DevFireflyControl';

export interface MobileMoreDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  onOpenSyncHistory: () => void;
  activeSyncCount: number;
  errorSyncCount: number;
  fireflyStatus: FireflyConnectionStatus | null;
  isDev: boolean;
  writesEnabled: boolean;
}

export const MobileMoreDrawer: React.FC<MobileMoreDrawerProps> = ({
  open,
  onOpenChange,
  activeTab,
  onSelectTab,
  onOpenSyncHistory,
  activeSyncCount,
  errorSyncCount,
  fireflyStatus,
  isDev,
  writesEnabled,
}) => {
  const handleTabClick = (tab: AppTab) => {
    onOpenChange(false);
    onSelectTab(tab);
  };

  const secondaryItems: Array<{
    tab: AppTab;
    label: string;
    description: string;
    icon: React.FC<{ className?: string; 'aria-hidden'?: boolean }>;
    isRose?: boolean;
  }> = [
    {
      tab: 'workbench',
      label: 'Receipt Workbench',
      description: 'Capture full receipts, splits & attachments',
      icon: Receipt,
    },
    {
      tab: 'workflows',
      label: 'Abbonamenti & Workflows',
      description: 'Shared subscriptions & meal-voucher splits',
      icon: Sparkles,
    },
    {
      tab: 'music-orders',
      label: 'Music Orders',
      description: 'Track digital music purchases & splits',
      icon: Music,
      isRose: true,
    },
  ];

  const itemFocusRing = isDev
    ? 'focus-visible:ring-amber-700'
    : 'focus-visible:ring-blue-600';

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px]" />
          <Drawer.Viewport className="fixed inset-0 z-50 flex items-end justify-center pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
            <Drawer.Popup className="w-full max-w-lg max-h-full overflow-y-auto overscroll-contain rounded-t-2xl bg-white border-t border-slate-200 shadow-2xl px-4 pt-2.5 pb-[max(1rem,env(safe-area-inset-bottom))] focus:outline-none">
              <Drawer.Content className="space-y-3">
                <div
                  aria-hidden="true"
                  className="mx-auto h-1.5 w-10 rounded-full bg-slate-300"
                />

                <div className="flex items-center justify-between gap-2 pb-1">
                  <Drawer.Title className="text-base font-bold text-slate-900 tracking-tight">
                    More Sections &amp; Tools
                  </Drawer.Title>
                  <Drawer.Close
                    aria-label="Close more menu"
                    className="p-2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </Drawer.Close>
                </div>

                <div className="space-y-1.5">
                  {secondaryItems.map(({ tab, label, description, icon: Icon, isRose }) => {
                    const isActive = activeTab === tab;
                    const activeClass = isRose
                      ? 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200'
                      : isDev
                        ? 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200/80'
                        : 'bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/70';

                    return (
                      <button
                        key={tab}
                        type="button"
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => handleTabClick(tab)}
                        className={`w-full min-h-[48px] px-3 py-2.5 rounded-xl flex items-center gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
                          isRose ? 'focus-visible:ring-rose-600' : itemFocusRing
                        } ${
                          isActive
                            ? activeClass
                            : 'text-slate-800 hover:bg-slate-50 active:bg-slate-100'
                        }`}
                      >
                        <span
                          className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                            isActive
                              ? isRose
                                ? 'bg-rose-100 text-rose-700'
                                : isDev
                                  ? 'bg-amber-100 text-amber-900'
                                  : 'bg-blue-100 text-blue-700'
                              : isRose
                                ? 'bg-rose-50 text-rose-600'
                                : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          <Icon className="w-4 h-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold truncate">{label}</span>
                          <span
                            className={`block text-xs truncate ${
                              isActive ? 'opacity-80' : 'text-slate-500'
                            }`}
                          >
                            {description}
                          </span>
                        </span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={onOpenSyncHistory}
                    className={`w-full min-h-[48px] px-3 py-2.5 rounded-xl flex items-center gap-3 text-left text-slate-800 hover:bg-slate-50 active:bg-slate-100 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${itemFocusRing}`}
                  >
                    <span className="w-9 h-9 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
                      <History className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold truncate">Sync History</span>
                      <span className="block text-xs text-slate-500 truncate">
                        Inspect background Firefly link &amp; propagation jobs
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {activeSyncCount > 0 && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 tabular-nums">
                          {activeSyncCount} active
                        </span>
                      )}
                      {errorSyncCount > 0 && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 tabular-nums">
                          {errorSyncCount} {errorSyncCount === 1 ? 'error' : 'errors'}
                        </span>
                      )}
                    </span>
                  </button>
                </div>

                <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {fireflyStatus ? (
                      fireflyStatus.connected ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium truncate">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            Firefly {fireflyStatus.version || 'Connected'}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-rose-700 font-medium truncate">
                          <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" aria-hidden="true" />
                          <span className="truncate">Firefly Offline</span>
                        </span>
                      )
                    ) : (
                      <span className="text-slate-500">...</span>
                    )}
                  </div>

                  {isDev ? (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${
                        writesEnabled
                          ? 'bg-rose-100 text-rose-800 border-rose-300/80'
                          : 'bg-amber-100 text-amber-900 border-amber-300/80'
                      }`}
                    >
                      <FlaskConical className="w-3 h-3" aria-hidden="true" />
                      {writesEnabled ? 'DEV · Writes' : 'DEV'}
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 shrink-0">
                      Companion
                    </span>
                  )}
                </div>
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
};

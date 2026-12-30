import React from 'react';
import { Drawer } from '@base-ui/react/drawer';
import { Ticket, X } from 'lucide-react';
import type { FireflyAssetAccount } from '../../types';
import { MealVoucherCalculator } from './MealVoucherCalculator';

export interface MealVoucherDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  voucherAccounts: FireflyAssetAccount[];
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
}

export const MealVoucherDrawer: React.FC<MealVoucherDrawerProps> = ({
  open,
  onOpenChange,
  voucherAccounts,
  loading,
  error,
  onRetry,
}) => {
  return (
    <Drawer.Root
      open={open}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
    >
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px]" />
          <Drawer.Viewport className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
            <Drawer.Popup className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl bg-white border-t sm:border border-slate-200 shadow-2xl px-4 sm:px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-6 max-h-[92dvh] overflow-y-auto focus:outline-none">
              <Drawer.Content className="space-y-4">
                <div
                  aria-hidden="true"
                  className="mx-auto h-1.5 w-10 rounded-full bg-slate-300 sm:hidden"
                />

                <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="p-2 rounded-xl bg-amber-50 text-amber-700 shrink-0 mt-0.5">
                      <Ticket className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <Drawer.Title className="text-base sm:text-lg font-bold text-slate-900 tracking-tight">
                        Buoni Pasto Calculator
                      </Drawer.Title>
                      <Drawer.Description className="text-xs text-slate-500 mt-0.5">
                        Calculate how many vouchers to use and the card remainder at checkout.
                      </Drawer.Description>
                    </div>
                  </div>

                  <Drawer.Close
                    aria-label="Close meal voucher drawer"
                    className="p-2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </Drawer.Close>
                </div>

                {error && (
                  <div role="alert" className="flex items-center justify-between gap-3 text-xs text-rose-800">
                    <span>Voucher balances unavailable: {error.message}</span>
                    <button type="button" onClick={onRetry} className="min-h-[44px] px-3 rounded-lg bg-rose-100 font-semibold">
                      Retry
                    </button>
                  </div>
                )}
                {loading && <p role="status" className="text-sm text-slate-600">Loading voucher balances...</p>}
                <MealVoucherCalculator voucherAccounts={voucherAccounts} />
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
};

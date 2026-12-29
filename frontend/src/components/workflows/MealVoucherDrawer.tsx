import React, { useEffect, useMemo, useState } from 'react';
import { Drawer } from '@base-ui/react/drawer';
import { Ticket, X } from 'lucide-react';
import type { FireflyAssetAccount } from '../../types';
import { MealVoucherSplitterCard } from './MealVoucherSplitterCard';

export interface MealVoucherDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetAccounts: FireflyAssetAccount[];
  assetAccountsLoading?: boolean;
  onMutation?: () => Promise<unknown> | void;
}

export const MealVoucherDrawer: React.FC<MealVoucherDrawerProps> = ({
  open,
  onOpenChange,
  assetAccounts,
  assetAccountsLoading = false,
  onMutation,
}) => {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setBusy(false);
    }
  }, [open]);

  const voucherBadgeText = useMemo(() => {
    const voucherAccounts = assetAccounts.filter(
      (account) => account.asset_type === 'meal_voucher'
    );
    if (
      voucherAccounts.length === 1 &&
      typeof voucherAccounts[0].usable_vouchers === 'number'
    ) {
      return `${voucherAccounts[0].usable_vouchers} usable · €${voucherAccounts[0].current_balance}`;
    }
    const countable = voucherAccounts.filter(
      (account) => typeof account.usable_vouchers === 'number'
    );
    if (countable.length > 0) {
      const totalUsable = countable.reduce(
        (sum, account) => sum + (account.usable_vouchers ?? 0),
        0
      );
      return `${totalUsable} usable`;
    }
    return null;
  }, [assetAccounts]);

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails: Drawer.Root.ChangeEventDetails
  ) => {
    if (
      !nextOpen &&
      busy &&
      (eventDetails.reason === 'escape-key' || eventDetails.reason === 'outside-press')
    ) {
      eventDetails.cancel();
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Drawer.Root
      open={open}
      disablePointerDismissal={busy}
      onOpenChange={handleOpenChange}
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
                        Buoni Pasto / Split Payment Wizard
                      </Drawer.Title>
                      <Drawer.Description className="text-xs text-slate-500 mt-0.5">
                        Auto-balances voucher limit + card remainder into 2 Firefly transactions
                      </Drawer.Description>
                      {voucherBadgeText && (
                        <span className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900 tabular-nums">
                          {voucherBadgeText}
                        </span>
                      )}
                    </div>
                  </div>

                  <Drawer.Close
                    disabled={busy}
                    aria-label="Close meal voucher drawer"
                    className="p-2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </Drawer.Close>
                </div>

                <MealVoucherSplitterCard
                  assetAccounts={assetAccounts}
                  assetAccountsLoading={assetAccountsLoading}
                  onMutation={onMutation}
                  compact
                  inDrawer
                  onBusyChange={setBusy}
                />
              </Drawer.Content>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
};

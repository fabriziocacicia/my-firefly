import React, { useEffect, useId, useRef } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  X,
} from 'lucide-react';
import { useModalBackdropClose } from '../../hooks/useModalBackdropClose';
import { SharedSubscription, SubscriptionExecuteResponse } from '../../types';
import { formatCents } from './subscriptionUtils';

export interface SharedSubscriptionSuccessModalProps {
  displayName: string;
  result: SubscriptionExecuteResponse;
  subscription?: SharedSubscription | null;
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const SharedSubscriptionSuccessModal: React.FC<SharedSubscriptionSuccessModalProps> = ({
  displayName,
  result,
  subscription = null,
  onClose,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const doneButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    doneButtonRef.current?.focus();
    return () => {
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
        return;
      }
      if (e.key === 'Tab' && !e.defaultPrevented && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const hasMixedCreditConfigured = Boolean(
    subscription?.supports_mixed_credit && subscription.credit_asset_account_id !== null
  );
  const backdropHandlers = useModalBackdropClose({ onClose });

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      {...backdropHandlers}
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-emerald-50 text-emerald-600 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-bold text-slate-900">
                Payment Posted to Firefly
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">{displayName}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close confirmation dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-4">
          <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200/80 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-bold text-slate-900 break-words">
                {result.description}
              </div>
              <div className="text-[11px] text-slate-600 inline-flex items-center space-x-1 mt-1">
                <CalendarClock className="w-3 h-3 shrink-0" />
                <span>{result.charge_timestamp}</span>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-sm font-bold text-emerald-800 tabular-nums">
                {formatCents(result.total_amount_cents)}
              </div>
              <div className="text-[11px] text-emerald-700">
                {result.transactions_created}{' '}
                {result.transactions_created === 1 ? 'transaction' : 'transactions'}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Created Transactions
            </div>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 bg-white">
              {result.created_transactions.map((tx, idx) => (
                <div
                  key={`${tx.role}-${tx.source_account_id}-${idx}`}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
                          tx.role === 'credit'
                            ? 'bg-sky-100 text-sky-800'
                            : 'bg-indigo-100 text-indigo-800'
                        }`}
                      >
                        {tx.role === 'credit' ? 'Credit TX' : 'Card TX'}
                      </span>
                      <span className="font-semibold text-slate-800 tabular-nums">
                        {tx.firefly_transaction_id !== null &&
                        tx.firefly_transaction_id !== undefined
                          ? `#${tx.firefly_transaction_id}`
                          : 'Created'}
                      </span>
                      <span className="text-slate-600 truncate">
                        • {tx.source_account_name}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {tx.split_count} {tx.split_count === 1 ? 'split' : 'splits'}
                    </div>
                  </div>
                  <span className="font-bold text-slate-900 tabular-nums shrink-0">
                    {formatCents(tx.total_cents)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {hasMixedCreditConfigured && subscription && (
            <div className="px-3.5 py-2.5 rounded-xl bg-sky-50/70 border border-sky-200/80 flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-sky-900 truncate">
                {subscription.credit_asset_account_name || 'Credit account'}
              </span>
              <span className="font-semibold text-sky-800 tabular-nums shrink-0">
                {subscription.live_credit_balance_cents !== null
                  ? `Live balance: ${formatCents(
                      Math.max(0, subscription.live_credit_balance_cents)
                    )}`
                  : 'Refreshing balance...'}
              </span>
            </div>
          )}

          {result.warnings.length > 0 && (
            <div className="space-y-1.5">
              {result.warnings.map((warning) => (
                <div
                  key={`${warning.code}-${warning.message}`}
                  role="status"
                  className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start space-x-2"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{warning.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex justify-end">
          <button
            ref={doneButtonRef}
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm transition"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

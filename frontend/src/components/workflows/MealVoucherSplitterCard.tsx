import React, { useEffect, useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Send,
  Ticket,
} from 'lucide-react';
import { api } from '../../api/client';
import { parseDecimalInput } from '../../lib/decimalInput';
import { queryKeys } from '../../lib/queryKeys';
import type { FireflyAssetAccount } from '../../types';
import { StoreCombobox } from '../common/StoreCombobox';

export interface MealVoucherSplitterCardProps {
  assetAccounts: FireflyAssetAccount[];
  assetAccountsLoading?: boolean;
  onMutation?: () => Promise<unknown> | void;
  compact?: boolean;
  inDrawer?: boolean;
  calculatorOnly?: boolean;
}

export const MealVoucherSplitterCard: React.FC<MealVoucherSplitterCardProps> = ({
  assetAccounts,
  assetAccountsLoading = false,
  onMutation,
  compact = false,
  inDrawer = false,
  calculatorOnly = false,
}) => {
  const queryClient = useQueryClient();
  const baseId = useId();
  const totalInputId = `${baseId}-total`;
  const valueInputId = `${baseId}-value`;
  const countInputId = `${baseId}-count`;
  const ticketSelectId = `${baseId}-ticket`;
  const cardSelectId = `${baseId}-card`;
  const postSectionId = `${baseId}-post-section`;

  const [destAccountId, setDestAccountId] = useState<number | ''>('');
  const [destAccountName, setDestAccountName] = useState<string>('');
  const [ticketAccountId, setTicketAccountId] = useState<number | ''>('');
  const [cardAccountId, setCardAccountId] = useState<number | ''>('');
  const [totalAmount, setTotalAmount] = useState('15.00');
  const [ticketCount, setTicketCount] = useState('1');
  const [ticketValue, setTicketValue] = useState('5.16');
  const [ticketValueEdited, setTicketValueEdited] = useState(false);
  const [voucherSubmitting, setVoucherSubmitting] = useState(false);
  const [voucherSuccess, setVoucherSuccess] = useState<string | null>(null);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [postExpanded, setPostExpanded] = useState(!compact);

  useEffect(() => {
    if (!assetAccounts.length) return;
    const defaultTicket =
      assetAccounts.find((a) => a.asset_type === 'meal_voucher') ?? assetAccounts[0];
    const defaultCard =
      assetAccounts.find(
        (a) => a.id !== defaultTicket.id && a.asset_type !== 'meal_voucher'
      ) ??
      assetAccounts[1] ??
      assetAccounts[0];
    setTicketAccountId((current) => current || defaultTicket.id);
    setCardAccountId((current) => current || defaultCard.id);
  }, [assetAccounts]);

  const selectedTicketAccount = assetAccounts.find((a) => a.id === ticketAccountId) ?? null;

  useEffect(() => {
    if (
      !ticketValueEdited &&
      selectedTicketAccount?.asset_type === 'meal_voucher' &&
      selectedTicketAccount.voucher_unit_value &&
      selectedTicketAccount.voucher_unit_value > 0
    ) {
      setTicketValue(selectedTicketAccount.voucher_unit_value.toFixed(2));
    }
  }, [selectedTicketAccount, ticketValueEdited]);

  const parsedTotal = parseDecimalInput(totalAmount);
  const parsedTicketValue = parseDecimalInput(ticketValue);
  const totalInvalid =
    totalAmount.trim() !== '' && (parsedTotal === null || parsedTotal <= 0);
  const ticketValueInvalid =
    ticketValue.trim() !== '' &&
    (parsedTicketValue === null || parsedTicketValue <= 0);

  const numericTotal = parsedTotal !== null && parsedTotal > 0 ? parsedTotal : 0;
  const count = parseInt(ticketCount, 10) || 0;
  const singleValue =
    parsedTicketValue !== null && parsedTicketValue > 0 ? parsedTicketValue : 0;
  const calculatedTicketTotal = Math.min(
    numericTotal,
    Math.round(count * singleValue * 100) / 100
  );
  const calculatedCardRemainder = Math.max(
    0,
    Math.round((numericTotal - calculatedTicketTotal) * 100) / 100
  );

  const usableVouchers =
    selectedTicketAccount?.asset_type === 'meal_voucher' &&
    typeof selectedTicketAccount.usable_vouchers === 'number'
      ? selectedTicketAccount.usable_vouchers
      : null;

  const maxFitCount = Math.max(
    0,
    Math.min(
      usableVouchers ?? 99,
      singleValue > 0 ? Math.floor((numericTotal + 1e-9) / singleValue) : 0
    )
  );

  const voucherAccounts = assetAccounts.filter((a) => a.asset_type === 'meal_voucher');
  const pillAccount =
    selectedTicketAccount?.asset_type === 'meal_voucher'
      ? selectedTicketAccount
      : voucherAccounts[0] ?? null;

  const hasTicketAccount = assetAccounts.some((account) => account.id === ticketAccountId);
  const hasCardAccount = assetAccounts.some((account) => account.id === cardAccountId);
  const canSubmit =
    !voucherSubmitting &&
    Boolean(destAccountId) &&
    hasTicketAccount &&
    hasCardAccount &&
    !totalInvalid &&
    !ticketValueInvalid &&
    parsedTotal !== null &&
    parsedTotal > 0 &&
    parsedTicketValue !== null &&
    parsedTicketValue > 0;

  const handleExecuteMealVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (calculatorOnly || !canSubmit) return;

    // Query notifications can reach React after the cache has already changed.
    const latest = queryClient.getQueryData<FireflyAssetAccount[]>(queryKeys.assetAccounts.all);
    if (
      !latest?.some((account) => account.id === ticketAccountId) ||
      !latest.some((account) => account.id === cardAccountId)
    ) {
      alert('Payment accounts changed. Check both accounts before submitting again.');
      return;
    }

    setVoucherSubmitting(true);
    setVoucherSuccess(null);
    setVoucherError(null);
    try {
      const res = await api.workflows.mealVoucherSplit({
        purchase_date: new Date().toISOString().split('T')[0],
        destination_account_id: Number(destAccountId),
        destination_account_name: destAccountName || 'Supermarket',
        ticket_account_id: Number(ticketAccountId),
        ticket_count: count,
        ticket_unit_value: singleValue,
        card_account_id: Number(cardAccountId),
        total_amount: numericTotal,
        description: `Grocery Shopping at ${destAccountName || 'Supermarket'}`,
      });
      setVoucherSuccess(
        `Successfully created 2 split transactions in Firefly! (Vouchers: €${res.ticket_amount.toFixed(2)}, Card: €${res.card_remainder.toFixed(2)})`
      );
    } catch (err) {
      setVoucherError(
        err instanceof Error ? err.message : 'Failed to create split transactions in Firefly'
      );
    } finally {
      await onMutation?.();
      setVoucherSubmitting(false);
    }
  };

  return (
    <div
      className={
        inDrawer
          ? 'space-y-4'
          : `${
              compact ? 'p-4 sm:p-5' : 'max-w-2xl p-6'
            } bg-white rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between`
      }
    >
      <div className={inDrawer ? 'space-y-4' : undefined}>
        {!inDrawer && (
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-slate-100">
            <div className="flex items-center space-x-3 min-w-0">
              <div className={`${compact ? 'p-2' : 'p-2.5'} rounded-xl bg-amber-50 text-amber-700 shrink-0`}>
                <Ticket className={compact ? 'w-5 h-5' : 'w-6 h-6'} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-slate-900">
                  Buoni Pasto / Split Payment Wizard
                </h2>
                <p className="text-xs text-slate-500">
                  Auto-balances voucher limit + card remainder into 2 Firefly transactions
                </p>
              </div>
            </div>

            {pillAccount && typeof pillAccount.usable_vouchers === 'number' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900 tabular-nums shrink-0">
                {pillAccount.usable_vouchers} usable · €{pillAccount.current_balance}
              </span>
            )}
          </div>
        )}

        {voucherSuccess && (
          <div
            className={`${
              inDrawer ? '' : 'mt-4 '
            }p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-start space-x-2`}
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{voucherSuccess}</span>
          </div>
        )}

        {voucherError && (
          <div
            role="alert"
            className={`${
              inDrawer ? '' : 'mt-4 '
            }p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start space-x-2`}
          >
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{voucherError}</span>
          </div>
        )}

        <form onSubmit={handleExecuteMealVoucher} className={`${inDrawer ? '' : 'mt-4 '}space-y-4`}>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor={totalInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                Total Cart Amount (€)
              </label>
              <input
                id={totalInputId}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                required
                aria-invalid={totalInvalid || undefined}
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                className={`w-full min-h-[44px] sm:min-h-0 px-3 py-2 border rounded-lg text-sm font-semibold tabular-nums ${
                  totalInvalid
                    ? 'border-rose-400 focus:ring-rose-500'
                    : 'border-slate-300'
                }`}
              />
            </div>

            <div>
              <label htmlFor={valueInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                Voucher Value (€)
              </label>
              <input
                id={valueInputId}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={ticketValueInvalid || undefined}
                value={ticketValue}
                onChange={(e) => {
                  setTicketValueEdited(true);
                  setTicketValue(e.target.value);
                }}
                className={`w-full min-h-[44px] sm:min-h-0 px-3 py-2 border rounded-lg text-sm tabular-nums ${
                  ticketValueInvalid
                    ? 'border-rose-400 focus:ring-rose-500'
                    : 'border-slate-300'
                }`}
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-1 mb-1">
                <label htmlFor={countInputId} className="block text-xs font-semibold text-slate-700 truncate">
                  Ticket Count
                </label>
                <button
                  type="button"
                  onClick={() => setTicketCount(String(maxFitCount))}
                  className="text-[11px] font-semibold text-amber-800 hover:text-amber-950 bg-amber-100/80 hover:bg-amber-200/80 px-1.5 py-0.5 rounded transition shrink-0 tabular-nums"
                >
                  Max ({maxFitCount})
                </button>
              </div>
              <input
                id={countInputId}
                type="number"
                inputMode="numeric"
                min="0"
                max={usableVouchers ?? 99}
                value={ticketCount}
                onChange={(e) => setTicketCount(e.target.value)}
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
              />
            </div>
          </div>

          {/* Live Calculation Preview */}
          <div className="p-3.5 bg-amber-50/60 rounded-xl border border-amber-200/80 text-xs">
            <span className="font-semibold text-amber-900 mb-1.5 flex items-center">
              <Calculator className="w-3.5 h-3.5 mr-1 shrink-0" aria-hidden="true" />
              {calculatorOnly ? 'Split Preview' : 'Firefly Split Preview'}
            </span>
            <div className="flex justify-between py-0.5 text-slate-700">
              <span>{calculatorOnly ? '1. Meal Vouchers:' : '1. Ticket Account Withdrawal:'}</span>
              <strong className="tabular-nums">€{calculatedTicketTotal.toFixed(2)}</strong>
            </div>
            <div className="flex justify-between py-0.5 text-slate-700">
              <span>{calculatorOnly ? '2. Card / Cash Remainder:' : '2. Card Account Remainder:'}</span>
              <strong className="tabular-nums">€{calculatedCardRemainder.toFixed(2)}</strong>
            </div>
            <div className="mt-1 pt-1 border-t border-amber-200/60 flex justify-between font-bold text-slate-900">
              <span>Total Balanced:</span>
              <span className="tabular-nums">€{numericTotal.toFixed(2)}</span>
            </div>
          </div>

          {!calculatorOnly && compact && (
            <button
              type="button"
              aria-expanded={postExpanded}
              aria-controls={postSectionId}
              onClick={() => setPostExpanded((prev) => !prev)}
              className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 flex items-center justify-between transition"
            >
              <span>Post split to Firefly III</span>
              {postExpanded ? (
                <ChevronUp className="w-4 h-4 text-slate-500" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500" aria-hidden="true" />
              )}
            </button>
          )}

          {!calculatorOnly && postExpanded && (
            <div id={postSectionId} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Supermarket / Expense Account
                </label>
                <StoreCombobox
                  value={destAccountId ? Number(destAccountId) : null}
                  accountNameHint={destAccountName}
                  disabled={voucherSubmitting}
                  onChange={(id, name) => {
                    setDestAccountId(id ?? '');
                    setDestAccountName(name);
                  }}
                  placeholder="Search store / expense account..."
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor={ticketSelectId} className="block text-xs font-semibold text-slate-700 mb-1">
                    Ticket Asset Account
                  </label>
                  <select
                    id={ticketSelectId}
                    disabled={assetAccountsLoading && assetAccounts.length === 0}
                    value={hasTicketAccount ? ticketAccountId : ''}
                    onChange={(e) => {
                      setTicketValueEdited(false);
                      setTicketAccountId(Number(e.target.value));
                    }}
                    className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {!hasTicketAccount && (
                      <option value="" disabled>
                        Select a ticket account
                      </option>
                    )}
                    {assetAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor={cardSelectId} className="block text-xs font-semibold text-slate-700 mb-1">
                    Remaining Balance Card / Cash Account
                  </label>
                  <select
                    id={cardSelectId}
                    disabled={assetAccountsLoading && assetAccounts.length === 0}
                    value={hasCardAccount ? cardAccountId : ''}
                    onChange={(e) => setCardAccountId(Number(e.target.value))}
                    className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {!hasCardAccount && (
                      <option value="" disabled>
                        Select a card or cash account
                      </option>
                    )}
                    {assetAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={!canSubmit}
                className="w-full min-h-[44px] py-2.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm transition flex items-center justify-center space-x-1.5"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
                <span>
                  {voucherSubmitting
                    ? 'Posting to Firefly...'
                    : 'Create Both Transactions in Firefly'}
                </span>
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};

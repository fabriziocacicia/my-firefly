import React, { useEffect, useId, useMemo, useState } from 'react';
import { Calculator } from 'lucide-react';
import { parseDecimalInput } from '../../lib/decimalInput';
import type { FireflyAssetAccount } from '../../types';

export interface MealVoucherSplitCalculation {
  count: number;
  maxFitCount: number;
  voucherAmount: number;
  cardRemainder: number;
}

/**
 * Pure split math shared by MealVoucherCalculator and MealVoucherSplitterCard.
 * Clamps negative/non-finite ticket counts to 0 and guarantees:
 * 0 <= voucherAmount <= numericTotal and voucherAmount + cardRemainder ≈ numericTotal.
 */
export function computeMealVoucherSplit(
  numericTotal: number,
  singleValue: number,
  rawCount: number,
  usableVouchers: number | null
): MealVoucherSplitCalculation {
  const safeTotal = Number.isFinite(numericTotal) && numericTotal > 0 ? numericTotal : 0;
  const safeUnitValue = Number.isFinite(singleValue) && singleValue > 0 ? singleValue : 0;
  const count = Number.isFinite(rawCount) ? Math.max(0, Math.trunc(rawCount)) : 0;
  const maxAllowed =
    usableVouchers !== null && Number.isFinite(usableVouchers)
      ? Math.max(0, Math.trunc(usableVouchers))
      : 99;
  const maxFitCount =
    safeTotal > 0 && safeUnitValue > 0
      ? Math.max(0, Math.min(maxAllowed, Math.floor((safeTotal + 1e-9) / safeUnitValue)))
      : 0;
  const voucherAmount = Math.min(
    safeTotal,
    Math.round(count * safeUnitValue * 100) / 100
  );
  const cardRemainder = Math.max(
    0,
    Math.round((safeTotal - voucherAmount) * 100) / 100
  );
  return { count, maxFitCount, voucherAmount, cardRemainder };
}

export interface MealVoucherCalculatorProps {
  assetAccounts: FireflyAssetAccount[];
}

export const MealVoucherCalculator: React.FC<MealVoucherCalculatorProps> = ({
  assetAccounts,
}) => {
  const baseId = useId();
  const accountSelectId = `${baseId}-account`;
  const totalInputId = `${baseId}-total`;
  const valueInputId = `${baseId}-value`;
  const countInputId = `${baseId}-count`;

  const voucherAccounts = useMemo(
    () => assetAccounts.filter((a) => a.asset_type === 'meal_voucher'),
    [assetAccounts]
  );

  const [selectedAccountId, setSelectedAccountId] = useState<number | ''>('');
  const [totalAmount, setTotalAmount] = useState('15.00');
  const [ticketCount, setTicketCount] = useState('1');
  const [ticketValue, setTicketValue] = useState('5.16');
  const [ticketValueEdited, setTicketValueEdited] = useState(false);

  useEffect(() => {
    if (!voucherAccounts.length) return;
    setSelectedAccountId((current) =>
      voucherAccounts.some((acc) => acc.id === current) ? current : voucherAccounts[0].id
    );
  }, [voucherAccounts]);

  const selectedVoucherAccount =
    voucherAccounts.find((a) => a.id === selectedAccountId) ?? voucherAccounts[0] ?? null;

  useEffect(() => {
    if (
      !ticketValueEdited &&
      selectedVoucherAccount?.voucher_unit_value &&
      selectedVoucherAccount.voucher_unit_value > 0
    ) {
      setTicketValue(selectedVoucherAccount.voucher_unit_value.toFixed(2));
    }
  }, [selectedVoucherAccount, ticketValueEdited]);

  const parsedTotal = parseDecimalInput(totalAmount);
  const parsedTicketValue = parseDecimalInput(ticketValue);
  const totalInvalid =
    totalAmount.trim() !== '' && (parsedTotal === null || parsedTotal <= 0);
  const ticketValueInvalid =
    ticketValue.trim() !== '' &&
    (parsedTicketValue === null || parsedTicketValue <= 0);

  const parsedCount = parseInt(ticketCount, 10);
  const countInvalid =
    ticketCount.trim() !== '' && (Number.isNaN(parsedCount) || parsedCount < 0);

  const numericTotal = parsedTotal !== null && parsedTotal > 0 ? parsedTotal : 0;
  const singleValue =
    parsedTicketValue !== null && parsedTicketValue > 0 ? parsedTicketValue : 0;
  const usableVouchers =
    typeof selectedVoucherAccount?.usable_vouchers === 'number'
      ? selectedVoucherAccount.usable_vouchers
      : null;

  const { maxFitCount, voucherAmount, cardRemainder } = computeMealVoucherSplit(
    numericTotal,
    singleValue,
    Number.isNaN(parsedCount) ? 0 : parsedCount,
    usableVouchers
  );

  return (
    <div className="space-y-4">
      {voucherAccounts.length > 1 && (
        <div>
          <label
            htmlFor={accountSelectId}
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Voucher Account
          </label>
          <select
            id={accountSelectId}
            value={selectedVoucherAccount?.id ?? ''}
            onChange={(e) => {
              setTicketValueEdited(false);
              setSelectedAccountId(Number(e.target.value));
            }}
            className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
          >
            {voucherAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name}
                {typeof acc.usable_vouchers === 'number'
                  ? ` (${acc.usable_vouchers} usable · €${acc.current_balance})`
                  : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="col-span-2 sm:col-span-1">
          <label
            htmlFor={totalInputId}
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Total Cart Amount (€)
          </label>
          <input
            id={totalInputId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={totalInvalid || undefined}
            value={totalAmount}
            onChange={(e) => setTotalAmount(e.target.value)}
            className={`w-full min-h-[44px] sm:min-h-0 px-3 py-2 border rounded-lg text-sm font-semibold tabular-nums ${
              totalInvalid ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-300'
            }`}
          />
        </div>

        <div>
          <label
            htmlFor={valueInputId}
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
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
            <label
              htmlFor={countInputId}
              className="block text-xs font-semibold text-slate-700 truncate"
            >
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
            aria-invalid={countInvalid || undefined}
            value={ticketCount}
            onChange={(e) => setTicketCount(e.target.value)}
            className={`w-full min-h-[44px] sm:min-h-0 px-3 py-2 border rounded-lg text-sm tabular-nums ${
              countInvalid ? 'border-rose-400 focus:ring-rose-500' : 'border-slate-300'
            }`}
          />
        </div>
      </div>

      <div className="p-3.5 bg-amber-50/60 rounded-xl border border-amber-200/80 text-xs">
        <span className="font-semibold text-amber-900 mb-1.5 flex items-center">
          <Calculator className="w-3.5 h-3.5 mr-1 shrink-0" aria-hidden="true" />
          Split Preview
        </span>
        <div className="flex justify-between py-0.5 text-slate-700">
          <span>1. Meal Vouchers:</span>
          <strong className="tabular-nums">€{voucherAmount.toFixed(2)}</strong>
        </div>
        <div className="flex justify-between py-0.5 text-slate-700">
          <span>2. Card / Cash Remainder:</span>
          <strong className="tabular-nums">€{cardRemainder.toFixed(2)}</strong>
        </div>
        <div className="mt-1 pt-1 border-t border-amber-200/60 flex justify-between font-bold text-slate-900">
          <span>Total Balanced:</span>
          <span className="tabular-nums">€{numericTotal.toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
};

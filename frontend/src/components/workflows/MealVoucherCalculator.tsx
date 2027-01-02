import React, { useId, useState } from 'react';
import { Calculator } from 'lucide-react';
import { parseMoneyInput } from '../../lib/decimalInput';
import { MAX_VOUCHERS_PER_PURCHASE } from '../../lib/voucherLimits';
import type { FireflyAssetAccount } from '../../types';
import { PortalSelect } from '../common/PortalSelect';

export interface MealVoucherSplitCalculation {
  count: number;
  maxFitCount: number;
  voucherAmount: number;
  cardRemainder: number;
}

/**
 * Pure split math for MealVoucherCalculator.
 * Clamps negative/non-finite ticket counts to 0 and caps per-purchase count at
 * MAX_VOUCHERS_PER_PURCHASE (8), guaranteeing:
 * 0 <= count <= 8, 0 <= voucherAmount <= min(numericTotal, 8 * singleValue),
 * and voucherAmount + cardRemainder ≈ numericTotal.
 */
export function computeMealVoucherSplit(
  numericTotal: number,
  singleValue: number,
  rawCount: number,
  usableVouchers: number | null
): MealVoucherSplitCalculation {
  const totalCents = Number.isFinite(numericTotal) ? Math.max(0, Math.round(numericTotal * 100)) : 0;
  const unitCents = Number.isFinite(singleValue) ? Math.max(0, Math.round(singleValue * 100)) : 0;
  const count = Number.isFinite(rawCount)
    ? Math.min(MAX_VOUCHERS_PER_PURCHASE, Math.max(0, Math.trunc(rawCount)))
    : 0;
  const maxAllowed =
    usableVouchers !== null && Number.isFinite(usableVouchers)
      ? Math.min(MAX_VOUCHERS_PER_PURCHASE, Math.max(0, Math.trunc(usableVouchers)))
      : MAX_VOUCHERS_PER_PURCHASE;
  const maxFitCount = unitCents ? Math.min(maxAllowed, Math.floor(totalCents / unitCents)) : 0;
  const voucherCents = Math.min(totalCents, count * unitCents);
  return {
    count,
    maxFitCount,
    voucherAmount: voucherCents / 100,
    cardRemainder: (totalCents - voucherCents) / 100,
  };
}

export interface MealVoucherCalculatorProps {
  voucherAccounts: FireflyAssetAccount[];
}

function parseCount(raw: string): number | null {
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

const fieldClass = 'w-full min-w-0 min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums aria-invalid:border-rose-500';
const labelClass = 'block text-xs font-semibold text-slate-700 mb-1';
const modeClass = 'flex-1 min-h-[44px] rounded-lg text-sm font-semibold text-slate-600 aria-pressed:bg-white aria-pressed:text-amber-900 aria-pressed:shadow-xs';

export const MealVoucherCalculator: React.FC<MealVoucherCalculatorProps> = ({
  voucherAccounts,
}) => {
  const baseId = useId();
  const totalInputId = `${baseId}-total`;
  const valueInputId = `${baseId}-value`;
  const countInputId = `${baseId}-count`;
  const availableInputId = `${baseId}-available`;
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [generic, setGeneric] = useState(false);
  const [totalAmount, setTotalAmount] = useState('15.00');
  const [ticketCount, setTicketCount] = useState<string | null>(null);
  const [genericValue, setGenericValue] = useState('5.16');
  const [available, setAvailable] = useState('');
  const selectedAccount =
    voucherAccounts.find(a => a.id === selectedAccountId) ??
    voucherAccounts.find(a => a.is_preferred_voucher) ??
    voucherAccounts[0];
  const account = generic ? undefined : selectedAccount;
  const ticketValue = account ? account.voucher_unit_value?.toFixed(2) ?? '' : genericValue;
  const numericTotal = parseMoneyInput(totalAmount) ?? 0;
  const singleValue = parseMoneyInput(ticketValue) ?? 0;
  const manualLimit = parseCount(available);
  const availableInvalid = !account && available !== '' && manualLimit === null;
  const limit = account ? account.usable_vouchers ?? 0 : availableInvalid ? 0 : manualLimit;
  const effectiveLimit =
    limit !== null ? Math.min(limit, MAX_VOUCHERS_PER_PURCHASE) : MAX_VOUCHERS_PER_PURCHASE;
  const countText = ticketCount ?? (limit === 0 ? '0' : '1');
  const parsedCount = parseCount(countText);
  const overLimit = parsedCount !== null && parsedCount > effectiveLimit;
  const limitedByAvailability = limit !== null && limit < MAX_VOUCHERS_PER_PURCHASE;
  const { maxFitCount, voucherAmount, cardRemainder } = computeMealVoucherSplit(
    numericTotal, singleValue, overLimit ? effectiveLimit : parsedCount ?? 0, limit
  );

  function changeMode(useGeneric: boolean) {
    if (generic === useGeneric) return;
    setGeneric(useGeneric);
    setTicketCount(null);
  }

  function updateCount(value: string) {
    if (!account) setGeneric(true);
    setTicketCount(value);
  }

  return (
    <div className="space-y-4">
      {voucherAccounts.length > 0 ? (
        <div role="group" aria-label="Voucher source" className="flex gap-1 p-1 rounded-xl bg-slate-100">
          <button type="button" className={modeClass} aria-pressed={!generic} onClick={() => changeMode(false)}>
            My vouchers
          </button>
          <button type="button" className={modeClass} aria-pressed={generic} onClick={() => changeMode(true)}>
            Generic vouchers
          </button>
        </div>
      ) : (
        <p className="text-sm font-semibold text-slate-700">Generic vouchers</p>
      )}

      {account && (
        <div className="space-y-1.5 text-sm font-semibold text-slate-800">
          {voucherAccounts.length === 1 ? <p>{account.name}</p> : (
            <PortalSelect
              ariaLabel="Voucher Account"
              listboxLabel="Voucher accounts"
              buttonClassName="min-h-[44px]"
              options={voucherAccounts.map(a => ({
                value: String(a.id), label: a.name, description: `€${a.current_balance}`,
              }))}
              value={String(account.id)}
              onChange={id => {
                if (Number(id) === account.id) return;
                setSelectedAccountId(Number(id));
                setTicketCount(null);
              }}
            />
          )}
          {account.usable_vouchers == null || !singleValue ? (
            <p role="alert" className="text-xs text-rose-700">Voucher details unavailable. Use generic vouchers instead.</p>
          ) : (
            <p className="text-xs text-amber-900 tabular-nums">{limit} usable · €{account.current_balance}</p>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor={totalInputId} className={labelClass}>Total Cart Amount (€)</label>
          <input
            id={totalInputId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={!numericTotal || undefined}
            value={totalAmount}
            onChange={(e) => setTotalAmount(e.target.value)}
            className={`${fieldClass} font-semibold`}
          />
        </div>

        <div>
          <label htmlFor={valueInputId} className={labelClass}>Voucher Value (€)</label>
          <input
            id={valueInputId}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            readOnly={Boolean(account)}
            aria-invalid={!singleValue || undefined}
            value={ticketValue}
            onChange={account ? undefined : (e) => {
              setGeneric(true);
              setGenericValue(e.target.value);
            }}
            className={`${fieldClass} read-only:bg-slate-100`}
          />
        </div>

        {!account && (
          <div className="col-span-2">
            <label htmlFor={availableInputId} className={labelClass}>
              Available vouchers (optional)
            </label>
            <input
              id={availableInputId}
              type="text"
              inputMode="numeric"
              placeholder="No limit"
              value={available}
              aria-invalid={availableInvalid || undefined}
              onChange={e => {
                setGeneric(true);
                setAvailable(e.target.value);
              }}
              className={fieldClass}
            />
            {limit !== null && !availableInvalid && singleValue > 0 && (
              <p className="mt-1 text-xs text-slate-600">Available: €{(limit * singleValue).toFixed(2)}</p>
            )}
          </div>
        )}
      </div>
      <div>
        <label htmlFor={countInputId} className={labelClass}>Ticket Count</label>
        <div className="flex gap-2">
          <input
            id={countInputId}
            type="text"
            inputMode="numeric"
            aria-invalid={parsedCount === null || overLimit || undefined}
            value={countText}
            onChange={e => updateCount(e.target.value)}
            className={fieldClass}
          />
          <button
            type="button"
            onClick={() => updateCount(String(maxFitCount))}
            className="min-w-[44px] min-h-[44px] text-sm font-semibold text-amber-900 bg-amber-100 hover:bg-amber-200 px-3 rounded-lg shrink-0 tabular-nums"
          >
            Max ({maxFitCount})
          </button>
        </div>
        {(!numericTotal || (!account && !singleValue)) && (
          <p role="alert" className="mt-1 text-xs text-rose-700">Enter positive amounts with at most two decimal places.</p>
        )}
        {(availableInvalid || parsedCount === null) && (
          <p role="alert" className="mt-1 text-xs text-rose-700">Use whole voucher counts of zero or more.</p>
        )}
        {overLimit && !availableInvalid && (
          <p role="alert" className="mt-1 text-xs text-rose-700">
            {limitedByAvailability
              ? `Only ${limit} available. Preview limited to ${limit}.`
              : `Maximum ${MAX_VOUCHERS_PER_PURCHASE} vouchers per purchase. Preview limited to ${MAX_VOUCHERS_PER_PURCHASE}.`}
          </p>
        )}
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

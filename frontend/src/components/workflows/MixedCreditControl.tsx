import React from 'react';
import { formatCents, formatCentsInput } from './subscriptionUtils';

export interface MixedCreditControlProps {
  slug: string;
  currencyCode: string;
  creditAccountName: string | null;
  liveCreditBalanceCents: number | null;
  effectiveTotalCents: number;
  creditAmountInput: string;
  parsedCreditCents: number | null;
  onChangeCreditInput: (nextInput: string) => void;
}

export const MixedCreditControl: React.FC<MixedCreditControlProps> = ({
  slug,
  currencyCode,
  creditAccountName,
  liveCreditBalanceCents,
  effectiveTotalCents,
  creditAmountInput,
  parsedCreditCents,
  onChangeCreditInput,
}) => {
  const liveCreditExceedsBalance =
    liveCreditBalanceCents !== null &&
    parsedCreditCents !== null &&
    parsedCreditCents > liveCreditBalanceCents;

  return (
    <div className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-200 space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-sky-900">
          {creditAccountName || 'Credit Account'}
        </span>
        <span className="text-sky-800 font-medium">
          {liveCreditBalanceCents !== null
            ? `Live balance: ${formatCents(liveCreditBalanceCents)}`
            : 'Live balance unavailable'}
        </span>
      </div>

      <div className="flex items-center space-x-2">
        <div className="flex-1">
          <label
            htmlFor={`${slug}-credit-used`}
            className="block text-[11px] font-semibold text-slate-700 mb-1"
          >
            Credit Used ({currencyCode})
          </label>
          <input
            id={`${slug}-credit-used`}
            type="text"
            inputMode="decimal"
            value={creditAmountInput}
            onChange={(e) => onChangeCreditInput(e.target.value)}
            className="w-full px-3 py-1.5 border border-sky-300 bg-white rounded-lg text-sm font-semibold"
          />
        </div>

        <div className="flex items-center space-x-1.5 pt-4">
          <button
            type="button"
            onClick={() => onChangeCreditInput('0.00')}
            className="px-2.5 py-1.5 rounded-lg border border-sky-300 bg-white hover:bg-sky-100 text-xs font-semibold text-sky-800"
          >
            0 €
          </button>
          <button
            type="button"
            onClick={() => {
              const available =
                liveCreditBalanceCents !== null
                  ? Math.max(0, liveCreditBalanceCents)
                  : effectiveTotalCents;
              const maxCredit = Math.min(available, effectiveTotalCents);
              onChangeCreditInput(formatCentsInput(maxCredit));
            }}
            className="px-2.5 py-1.5 rounded-lg border border-sky-300 bg-white hover:bg-sky-100 text-xs font-semibold text-sky-800"
          >
            Max
          </button>
        </div>
      </div>

      {liveCreditExceedsBalance && (
        <div className="text-[11px] text-amber-800 font-medium">
          Entered credit exceeds live Firefly balance (
          {formatCents(liveCreditBalanceCents ?? 0)}).
        </div>
      )}
    </div>
  );
};

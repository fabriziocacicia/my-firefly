import React, { useMemo } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { PortalSelect, PortalSelectOption } from '../common/PortalSelect';
import { ITALIAN_MONTHS } from './subscriptionUtils';

export interface BillingPeriodControlProps {
  displayName: string;
  defaultMonthOffset: number;
  billingMonth: number;
  billingYearInput: string;
  isManual: boolean;
  onShift: (delta: number) => void;
  onMonthChange: (month: number) => void;
  onYearChange: (yearInput: string) => void;
  onReset: () => void;
}

export const BillingPeriodControl: React.FC<BillingPeriodControlProps> = ({
  displayName,
  defaultMonthOffset,
  billingMonth,
  billingYearInput,
  isManual,
  onShift,
  onMonthChange,
  onYearChange,
  onReset,
}) => {
  const monthOptions: PortalSelectOption[] = useMemo(
    () =>
      ITALIAN_MONTHS.map((name, idx) => ({
        value: String(idx + 1),
        label: name,
      })),
    []
  );

  return (
  <div>
    <div className="flex items-center justify-between mb-1">
      <span className="text-xs font-semibold text-slate-700">
        Billing Month &amp; Year
      </span>
      {isManual ? (
        <button
          type="button"
          onClick={onReset}
          className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center space-x-1"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Reset suggestion</span>
        </button>
      ) : (
        <span className="text-[11px] text-slate-400">
          Suggested ({defaultMonthOffset === 0 ? 'same month' : '+1 month'})
        </span>
      )}
    </div>

    <div className="flex items-center space-x-2">
      <button
        type="button"
        onClick={() => onShift(-1)}
        aria-label={`${displayName} previous billing month`}
        className="p-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      <PortalSelect
        ariaLabel={`${displayName} billing month`}
        listboxLabel={`${displayName} billing months`}
        value={String(billingMonth)}
        options={monthOptions}
        onChange={(val) => onMonthChange(Number(val))}
        className="flex-1 min-w-0"
        buttonClassName="font-semibold"
      />

      <input
        type="number"
        inputMode="numeric"
        aria-label={`${displayName} billing year`}
        min={2000}
        max={2100}
        value={billingYearInput}
        onChange={(e) => onYearChange(e.target.value)}
        className="w-24 px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold text-center tabular-nums"
      />

      <button
        type="button"
        onClick={() => onShift(1)}
        aria-label={`${displayName} next billing month`}
        className="p-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  </div>
  );
};

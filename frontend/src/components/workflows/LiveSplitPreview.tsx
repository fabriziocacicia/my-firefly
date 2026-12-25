import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Loader2,
  ReceiptText,
} from 'lucide-react';
import { SubscriptionPreviewResponse } from '../../types';
import { formatCents } from './subscriptionUtils';

export interface LiveSplitPreviewProps {
  preview: SubscriptionPreviewResponse | null;
  loading: boolean;
  error: string | null;
  allowDuplicate: boolean;
  onAllowDuplicateChange: (checked: boolean) => void;
  onSelectRoundingTarget: (personId: number | null) => void;
}

export const LiveSplitPreview: React.FC<LiveSplitPreviewProps> = ({
  preview,
  loading,
  error,
  allowDuplicate,
  onAllowDuplicateChange,
  onSelectRoundingTarget,
}) => {
  const autoExpandTxDetails = Boolean(
    preview && (preview.planned_transactions.length > 1 || preview.warnings.length > 0)
  );
  const [prevAutoExpandTxDetails, setPrevAutoExpandTxDetails] =
    useState(autoExpandTxDetails);
  const [txDetailsOpen, setTxDetailsOpen] = useState(autoExpandTxDetails);

  if (autoExpandTxDetails !== prevAutoExpandTxDetails) {
    setPrevAutoExpandTxDetails(autoExpandTxDetails);
    setTxDetailsOpen(autoExpandTxDetails);
  }

  if (error) {
    return (
      <div
        role="alert"
        className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start space-x-2"
      >
        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>{error}</span>
      </div>
    );
  }

  if (!preview && loading) {
    return (
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 flex items-center space-x-2">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
        <span>Calculating split preview...</span>
      </div>
    );
  }

  if (!preview) {
    return null;
  }

  const totalPlannedSplits = preview.planned_transactions.reduce(
    (sum, group) => sum + group.splits.length,
    0
  );

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Firefly Preview
          </div>
          <div className="text-sm font-bold text-slate-900">{preview.description}</div>
          <div className="text-[11px] text-slate-500 inline-flex items-center space-x-1 mt-0.5">
            <CalendarClock className="w-3 h-3" />
            <span>{preview.charge_timestamp}</span>
          </div>
        </div>
        <div className="text-right">
          <div className="text-sm font-bold text-slate-900">
            {formatCents(preview.total_amount_cents)}
          </div>
          {loading ? (
            <div className="text-[11px] text-indigo-600 inline-flex items-center space-x-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Updating...</span>
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">
              {preview.planned_transactions.length === 1
                ? '1 Firefly transaction'
                : `${preview.planned_transactions.length} Firefly transactions`}
            </div>
          )}
        </div>
      </div>

      {preview.warnings.length > 0 && (
        <div className="space-y-2">
          {preview.warnings.map((warning) => (
            <div
              key={`${warning.code}-${warning.message}`}
              role="status"
              className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start space-x-2"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{warning.message}</span>
            </div>
          ))}
        </div>
      )}

      <div>
        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-2">
          <span>Recipient Shares</span>
          {preview.remainder_cents > 0 && (
            <span className="normal-case font-medium text-indigo-700">
              Click a participant to assign -0.01 €
            </span>
          )}
        </div>
        <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
          {preview.shares.map((share) => {
            const targetPersonId = share.is_self ? null : share.person_id;
            return (
              <div
                key={share.recipient_key}
                className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center space-x-1.5">
                    <span className="font-semibold text-slate-800 truncate">
                      {share.display_name}
                    </span>
                    {share.is_self && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">
                        You
                      </span>
                    )}
                    <span className="text-[11px] text-slate-400">×{share.weight}</span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    → {share.destination_account_name}
                  </div>
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  {preview.remainder_cents > 0 && (
                    <button
                      type="button"
                      aria-pressed={share.is_rounding_recipient}
                      onClick={() => onSelectRoundingTarget(targetPersonId)}
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border transition ${
                        share.is_rounding_recipient
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-white border-slate-200 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                      }`}
                    >
                      {share.is_rounding_recipient ? '-0.01 €' : 'Give -0.01 €'}
                    </button>
                  )}
                  <span className="font-bold text-slate-900 tabular-nums w-16 text-right">
                    {formatCents(share.amount_cents)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <button
          type="button"
          aria-expanded={txDetailsOpen}
          onClick={() => setTxDetailsOpen((prev) => !prev)}
          className="w-full px-3.5 py-2.5 bg-slate-50/80 hover:bg-slate-100/70 transition flex items-center justify-between gap-2 text-left"
        >
          <div className="flex items-center space-x-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Planned Firefly Transactions
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-200/80 text-slate-700 text-[10px] font-semibold tabular-nums">
              {preview.planned_transactions.length} TX • {totalPlannedSplits}{' '}
              {totalPlannedSplits === 1 ? 'split' : 'splits'}
            </span>
          </div>
          {txDetailsOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
          )}
        </button>

        {txDetailsOpen && (
          <div className="p-3 border-t border-slate-200 space-y-2.5">
            {preview.planned_transactions.map((group) => (
              <div
                key={`${group.role}-${group.source_account_id}`}
                className="bg-slate-50/60 rounded-lg border border-slate-200 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-xs pb-1.5 border-b border-slate-200/80">
                  <div className="flex items-center space-x-2 min-w-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide shrink-0 ${
                        group.role === 'credit'
                          ? 'bg-sky-100 text-sky-800'
                          : 'bg-indigo-100 text-indigo-800'
                      }`}
                    >
                      {group.role === 'credit' ? 'Credit TX' : 'Card TX'}
                    </span>
                    <span className="font-semibold text-slate-800 truncate">
                      {group.source_account_name}
                    </span>
                  </div>
                  <span className="font-bold text-slate-900 tabular-nums shrink-0">
                    {formatCents(group.total_cents)}
                  </span>
                </div>

                <div className="divide-y divide-slate-200/70">
                  {group.splits.map((split, idx) => (
                    <div
                      key={`${split.recipient_key}-${idx}`}
                      className="flex items-start justify-between gap-3 py-1.5 first:pt-0 last:pb-0 text-xs text-slate-700"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-medium text-slate-800">{split.display_name}</span>
                          <span className="text-slate-400">→</span>
                          <span className="text-slate-600">{split.destination_account_name}</span>
                        </div>
                        {(split.category_name ||
                          (split.bill_id !== null && split.bill_id !== undefined) ||
                          split.tags.length > 0) && (
                          <div className="flex flex-wrap items-center gap-1">
                            {split.category_name && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">
                                {split.category_name}
                              </span>
                            )}
                            {split.bill_id !== null && split.bill_id !== undefined && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold inline-flex items-center space-x-0.5">
                                <ReceiptText className="w-2.5 h-2.5" />
                                <span>Bill</span>
                              </span>
                            )}
                            {split.tags.map((tag) => (
                              <span
                                key={tag}
                                className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px]"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <span className="font-semibold text-slate-900 tabular-nums shrink-0 text-right">
                        {formatCents(split.amount_cents)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {(preview.requires_duplicate_confirmation || preview.duplicate_matches.length > 0) && (
        <div
          role="alert"
          className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900 space-y-2"
        >
          <div className="font-bold flex items-center space-x-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Possible duplicate found in Firefly</span>
          </div>
          <ul className="space-y-1 pl-5 list-disc text-[11px] text-amber-800">
            {preview.duplicate_matches.map((match) => (
              <li key={match.transaction_group_id}>
                <span className="font-semibold">{match.description}</span> ({match.date} • €
                {match.amount}
                {match.source_name ? ` • ${match.source_name}` : ''})
              </li>
            ))}
          </ul>
          <label className="flex items-start space-x-2 pt-1 cursor-pointer font-semibold">
            <input
              type="checkbox"
              checked={allowDuplicate}
              onChange={(e) => onAllowDuplicateChange(e.target.checked)}
              className="mt-0.5 rounded border-amber-400 text-amber-700 focus:ring-amber-500"
            />
            <span>Confirm posting anyway (duplicate check acknowledged)</span>
          </label>
        </div>
      )}
    </div>
  );
};

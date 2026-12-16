import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Cloud,
  Music2,
  RotateCcw,
  Send,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  MonthlyMemberOverride,
  SharedSubscription,
  SubscriptionPreviewRequest,
  SubscriptionPreviewResponse,
} from '../../types';
import { LiveSplitPreview } from './LiveSplitPreview';
import {
  ITALIAN_MONTHS,
  formatCents,
  formatCentsInput,
  getCurrentTimeString,
  getErrorMessage,
  getTodayDateString,
  parseEuroInputToCents,
  shiftBillingMonth,
  suggestBillingMonth,
} from './subscriptionUtils';

export interface SharedSubscriptionCardProps {
  subscription: SharedSubscription;
  assetAccounts: FireflyAssetAccount[];
  assetAccountsLoading?: boolean;
  assetAccountsError?: string | null;
  onConfigure: () => void;
  onExecuted: () => Promise<void> | void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export const SharedSubscriptionCard: React.FC<SharedSubscriptionCardProps> = ({
  subscription,
  assetAccounts,
  assetAccountsLoading = false,
  assetAccountsError = null,
  onConfigure,
  onExecuted,
}) => {
  const isSpotify = subscription.slug === 'spotify';

  const [chargeDate, setChargeDate] = useState<string>(() => getTodayDateString());
  const [chargeTime, setChargeTime] = useState<string>(() => getCurrentTimeString());
  const initialPeriod = useMemo(
    () => suggestBillingMonth(chargeDate, subscription.default_month_offset),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [billingMonth, setBillingMonth] = useState<number>(initialPeriod.month);
  const [billingYearInput, setBillingYearInput] = useState<string>(
    String(initialPeriod.year)
  );
  const [isBillingPeriodManual, setIsBillingPeriodManual] = useState(false);

  const computeSuggestedCreditInput = (sub: SharedSubscription): string => {
    if (!sub.supports_mixed_credit || sub.credit_asset_account_id === null) {
      return '0.00';
    }
    const available = Math.max(0, sub.live_credit_balance_cents ?? 0);
    return formatCentsInput(Math.min(available, Math.max(0, sub.total_amount_cents)));
  };

  const [creditAmountInput, setCreditAmountInput] = useState<string>(() =>
    computeSuggestedCreditInput(subscription)
  );
  const [creditUserEdited, setCreditUserEdited] = useState(false);

  const eligibleFallbackAccounts = useMemo(
    () =>
      assetAccounts.filter(
        (acc) =>
          acc.id !== subscription.credit_asset_account_id &&
          (acc.active !== false || acc.id === subscription.last_fallback_asset_account_id)
      ),
    [
      assetAccounts,
      subscription.credit_asset_account_id,
      subscription.last_fallback_asset_account_id,
    ]
  );

  const resolveDefaultFallbackId = (
    sub: SharedSubscription,
    accounts: FireflyAssetAccount[]
  ): number | null => {
    if (
      sub.last_fallback_asset_account_id !== null &&
      accounts.some((a) => a.id === sub.last_fallback_asset_account_id)
    ) {
      return sub.last_fallback_asset_account_id;
    }
    return accounts[0]?.id ?? null;
  };

  const [fallbackAssetAccountId, setFallbackAssetAccountId] = useState<number | null>(() =>
    resolveDefaultFallbackId(subscription, eligibleFallbackAccounts)
  );
  const [fallbackUserEdited, setFallbackUserEdited] = useState(false);

  // One-off monthly overrides ("This month only")
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [overrideTotalInput, setOverrideTotalInput] = useState('');
  const [overrideSelfWeightInput, setOverrideSelfWeightInput] = useState('');
  const [memberWeightOverrides, setMemberWeightOverrides] = useState<Record<number, string>>({});

  // undefined = use saved subscription default; null = "You"; number = person_id
  const [roundingOverride, setRoundingOverride] = useState<number | null | undefined>(undefined);

  const [preview, setPreview] = useState<SubscriptionPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeSuccess, setExecuteSuccess] = useState<string | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);

  // Keep credit proposal synced when subscription live balance / config refreshes unless user edited
  useEffect(() => {
    if (!creditUserEdited) {
      setCreditAmountInput(computeSuggestedCreditInput(subscription));
    }
  }, [
    creditUserEdited,
    subscription.supports_mixed_credit,
    subscription.credit_asset_account_id,
    subscription.live_credit_balance_cents,
    subscription.total_amount_cents,
  ]);

  // Keep fallback account synced with async assetAccounts load and last_fallback_asset_account_id
  useEffect(() => {
    if (!fallbackUserEdited) {
      setFallbackAssetAccountId(
        resolveDefaultFallbackId(subscription, eligibleFallbackAccounts)
      );
      return;
    }
    if (
      fallbackAssetAccountId !== null &&
      !eligibleFallbackAccounts.some((acc) => acc.id === fallbackAssetAccountId)
    ) {
      setFallbackAssetAccountId(
        resolveDefaultFallbackId(subscription, eligibleFallbackAccounts)
      );
    }
  }, [
    eligibleFallbackAccounts,
    fallbackAssetAccountId,
    fallbackUserEdited,
    subscription.last_fallback_asset_account_id,
  ]);

  const parsedBillingYear = /^\d{4}$/.test(billingYearInput.trim())
    ? Number(billingYearInput.trim())
    : NaN;

  // Auto-reset billing period suggestion if subscription offset/date changes and user hasn't edited
  const handleChargeDateChange = (nextDate: string) => {
    setChargeDate(nextDate);
    setExecuteSuccess(null);
    if (!isBillingPeriodManual) {
      const suggested = suggestBillingMonth(nextDate, subscription.default_month_offset);
      setBillingMonth(suggested.month);
      setBillingYearInput(String(suggested.year));
    }
  };

  const handleShiftPeriod = (delta: number) => {
    const baseYear =
      Number.isInteger(parsedBillingYear) && parsedBillingYear >= 2000 && parsedBillingYear <= 2100
        ? parsedBillingYear
        : new Date().getFullYear();
    const shifted = shiftBillingMonth(billingMonth, baseYear, delta);
    setBillingMonth(shifted.month);
    setBillingYearInput(String(shifted.year));
    setIsBillingPeriodManual(true);
    setExecuteSuccess(null);
  };

  const handleResetPeriod = () => {
    const suggested = suggestBillingMonth(chargeDate, subscription.default_month_offset);
    setBillingMonth(suggested.month);
    setBillingYearInput(String(suggested.year));
    setIsBillingPeriodManual(false);
    setExecuteSuccess(null);
  };

  // Reset duplicate ack whenever core transaction identity changes
  useEffect(() => {
    setAllowDuplicate(false);
  }, [subscription.slug, billingMonth, billingYearInput, chargeDate]);

  // Reset one-off rounding / prune stale member overrides when saved config updates
  useEffect(() => {
    setRoundingOverride(undefined);
    const activeIds = new Set(subscription.members.map((m) => m.person_id));
    setMemberWeightOverrides((prev) => {
      const next: Record<number, string> = {};
      let changed = false;
      for (const [key, val] of Object.entries(prev)) {
        const id = Number(key);
        if (activeIds.has(id)) {
          next[id] = val;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [subscription.updated_at, subscription.default_rounding_target_person_id, subscription.members]);

  const hasMixedCreditEnabled =
    subscription.supports_mixed_credit && subscription.credit_asset_account_id !== null;

  const parsedOverrideTotalCents =
    overrideTotalInput.trim() === '' ? null : parseEuroInputToCents(overrideTotalInput);
  const effectiveTotalCents =
    parsedOverrideTotalCents !== null ? parsedOverrideTotalCents : subscription.total_amount_cents;

  const parsedCreditCents = hasMixedCreditEnabled
    ? parseEuroInputToCents(creditAmountInput)
    : 0;
  const effectiveCreditCents = hasMixedCreditEnabled ? parsedCreditCents ?? 0 : 0;
  const cardNeeded = effectiveCreditCents < effectiveTotalCents;

  const hasActiveOverrides =
    overrideTotalInput.trim() !== '' ||
    overrideSelfWeightInput.trim() !== '' ||
    subscription.members.some(
      (member) => (memberWeightOverrides[member.person_id] ?? '').trim() !== ''
    );

  const resetOverrides = () => {
    setOverrideTotalInput('');
    setOverrideSelfWeightInput('');
    setMemberWeightOverrides({});
    setRoundingOverride(undefined);
  };

  const buildPreviewRequestPayload = (): {
    payload: SubscriptionPreviewRequest | null;
    validationError: string | null;
    deferringAccountsLoad?: boolean;
  } => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(chargeDate)) {
      return { payload: null, validationError: 'Choose a valid charge date.' };
    }
    if (!/^\d{2}:\d{2}$/.test(chargeTime)) {
      return { payload: null, validationError: 'Choose a valid charge time.' };
    }
    if (!Number.isInteger(parsedBillingYear) || parsedBillingYear < 2000 || parsedBillingYear > 2100) {
      return { payload: null, validationError: 'Billing year must be between 2000 and 2100.' };
    }
    if (overrideTotalInput.trim() !== '') {
      if (parsedOverrideTotalCents === null || parsedOverrideTotalCents < 1) {
        return {
          payload: null,
          validationError: 'One-off monthly total must be greater than €0.00.',
        };
      }
    }
    if (effectiveTotalCents < 1) {
      return { payload: null, validationError: 'Total monthly amount must be > €0.00.' };
    }

    let overrideSelfWeight: number | null = null;
    if (overrideSelfWeightInput.trim() !== '') {
      const parsed = Number(overrideSelfWeightInput);
      if (!Number.isInteger(parsed) || parsed < 0) {
        return {
          payload: null,
          validationError: 'One-off self shares must be an integer >= 0.',
        };
      }
      overrideSelfWeight = parsed;
    }

    const hasAnyMemberOverride = subscription.members.some(
      (member) => (memberWeightOverrides[member.person_id] ?? '').trim() !== ''
    );
    const fullMemberOverrides: MonthlyMemberOverride[] = [];
    for (const member of subscription.members) {
      const raw = memberWeightOverrides[member.person_id];
      if (raw !== undefined && raw.trim() !== '') {
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 0) {
          return {
            payload: null,
            validationError: `One-off shares for ${member.display_name} must be an integer >= 0.`,
          };
        }
        fullMemberOverrides.push({ person_id: member.person_id, weight: parsed });
      } else if (hasAnyMemberOverride) {
        fullMemberOverrides.push({ person_id: member.person_id, weight: member.weight });
      }
    }

    if (hasMixedCreditEnabled) {
      if (parsedCreditCents === null) {
        return { payload: null, validationError: 'Enter a valid Apple Credit amount.' };
      }
      if (parsedCreditCents > effectiveTotalCents) {
        return {
          payload: null,
          validationError: `Apple Credit used (${formatCents(
            parsedCreditCents
          )}) cannot exceed total (${formatCents(effectiveTotalCents)}).`,
        };
      }
    }

    if (cardNeeded && fallbackAssetAccountId === null) {
      if (assetAccountsLoading) {
        return { payload: null, validationError: null, deferringAccountsLoad: true };
      }
      return {
        payload: null,
        validationError:
          assetAccountsError || 'Select a payment card / fallback asset account.',
      };
    }

    // Ensure rounding target still refers to an active participant (weight > 0)
    const effectiveSelfWeight = overrideSelfWeight ?? subscription.self_weight;
    const activeMemberIds = new Set<number>();
    for (const member of subscription.members) {
      const override = fullMemberOverrides.find((o) => o.person_id === member.person_id);
      const effectiveWeight = override ? override.weight : member.weight;
      if (effectiveWeight > 0) {
        activeMemberIds.add(member.person_id);
      }
    }

    if (effectiveSelfWeight <= 0 && activeMemberIds.size === 0) {
      return {
        payload: null,
        validationError: 'At least one participant must have shares > 0.',
      };
    }

    let safeRoundingTarget: number | null | undefined = roundingOverride;
    if (safeRoundingTarget === null && effectiveSelfWeight <= 0) {
      safeRoundingTarget = undefined;
    } else if (
      typeof safeRoundingTarget === 'number' &&
      !activeMemberIds.has(safeRoundingTarget)
    ) {
      safeRoundingTarget = undefined;
    }

    const payload: SubscriptionPreviewRequest = {
      charge_date: chargeDate,
      charge_time: chargeTime,
      billing_month: billingMonth,
      billing_year: parsedBillingYear,
      fallback_asset_account_id: cardNeeded ? fallbackAssetAccountId : null,
      credit_amount_cents: effectiveCreditCents,
      ...(safeRoundingTarget !== undefined
        ? { rounding_target_person_id: safeRoundingTarget }
        : {}),
      ...(parsedOverrideTotalCents !== null
        ? { override_total_amount_cents: parsedOverrideTotalCents }
        : {}),
      ...(overrideSelfWeight !== null ? { override_self_weight: overrideSelfWeight } : {}),
      ...(hasAnyMemberOverride ? { member_overrides: fullMemberOverrides } : {}),
    };

    return { payload, validationError: null };
  };

  const {
    payload: requestPayload,
    validationError,
    deferringAccountsLoad,
  } = buildPreviewRequestPayload();
  const payloadKey = requestPayload ? JSON.stringify(requestPayload) : '';

  useEffect(() => {
    if (!subscription.is_configured) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    if (deferringAccountsLoad) {
      if (previewAbortRef.current) {
        previewAbortRef.current.abort();
      }
      setPreviewError(null);
      setPreviewLoading(true);
      return;
    }

    if (validationError || !requestPayload) {
      if (previewAbortRef.current) {
        previewAbortRef.current.abort();
      }
      setPreviewLoading(false);
      setPreviewError(validationError);
      return;
    }

    setPreviewError(null);
    setPreviewLoading(true);

    const controller = new AbortController();
    previewAbortRef.current = controller;

    const timer = setTimeout(async () => {
      try {
        const result = await api.sharedSubscriptions.preview(
          subscription.slug,
          requestPayload,
          controller.signal
        );
        if (!controller.signal.aborted) {
          setPreview(result);
          setPreviewError(null);
          setPreviewLoading(false);
        }
      } catch (err: unknown) {
        if (isAbortError(err) || controller.signal.aborted) {
          return;
        }
        setPreviewLoading(false);
        setPreviewError(getErrorMessage(err, 'Unable to compute subscription preview.'));
      }
    }, 120);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    subscription.is_configured,
    subscription.slug,
    subscription.updated_at,
    payloadKey,
    validationError,
    deferringAccountsLoad,
  ]);

  const canSubmit =
    subscription.is_configured &&
    !executing &&
    !previewLoading &&
    requestPayload !== null &&
    preview !== null &&
    !previewError &&
    (!cardNeeded || fallbackAssetAccountId !== null) &&
    (!preview.requires_duplicate_confirmation || allowDuplicate);

  const handleExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestPayload || !canSubmit) return;

    setExecuting(true);
    setExecuteError(null);
    setExecuteSuccess(null);

    try {
      const result = await api.sharedSubscriptions.execute(subscription.slug, {
        ...requestPayload,
        allow_duplicate: allowDuplicate,
      });
      const txSummary = result.created_transactions
        .map((tx) => {
          const roleLabel = tx.role === 'credit' ? 'Credit' : 'Card';
          const idPart = tx.firefly_transaction_id ? `#${tx.firefly_transaction_id}` : 'created';
          return `${roleLabel} ${idPart} (${formatCents(tx.total_cents)})`;
        })
        .join(' + ');

      setExecuteSuccess(
        `Posted "${result.description}" (${result.transactions_created} TX: ${txSummary})`
      );
      setAllowDuplicate(false);
      setCreditUserEdited(false);
      setFallbackUserEdited(false);
      resetOverrides();
      await onExecuted();
    } catch (err: unknown) {
      setExecuteError(getErrorMessage(err, 'Failed to create Firefly transaction(s).'));
    } finally {
      setExecuting(false);
    }
  };

  const iconBgClass = isSpotify
    ? 'bg-emerald-50 text-emerald-700'
    : 'bg-sky-50 text-sky-700';

  const ServiceIcon = isSpotify ? Music2 : Cloud;

  if (!subscription.is_configured) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between space-y-4">
        <div>
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center space-x-3">
              <div className={`p-2.5 rounded-xl ${iconBgClass}`}>
                <ServiceIcon className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className="text-base font-bold text-slate-900">
                    {subscription.display_name}
                  </h3>
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
                    Not configured
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure amounts, accounts, and shared family members to enable 1-click entry.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onConfigure}
              aria-label={`Configure ${subscription.display_name}`}
              className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>

          {subscription.missing_config_reasons.length > 0 && (
            <ul className="mt-4 space-y-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3.5 list-disc pl-6">
              {subscription.missing_config_reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </div>

        <button
          type="button"
          onClick={onConfigure}
          className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm transition inline-flex items-center justify-center space-x-1.5"
        >
          <Settings className="w-4 h-4" />
          <span>Configure {subscription.display_name}</span>
        </button>
      </div>
    );
  }

  const totalSharesCount =
    subscription.self_weight +
    subscription.members.reduce((sum, member) => sum + member.weight, 0);

  const liveCreditExceedsBalance =
    hasMixedCreditEnabled &&
    subscription.live_credit_balance_cents !== null &&
    parsedCreditCents !== null &&
    parsedCreditCents > subscription.live_credit_balance_cents;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between space-y-5">
      <div>
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center space-x-3">
            <div className={`p-2.5 rounded-xl ${iconBgClass}`}>
              <ServiceIcon className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {subscription.display_name}
              </h3>
              <p className="text-xs text-slate-500">
                {formatCents(subscription.total_amount_cents)} / mo • {totalSharesCount} shares •{' '}
                {subscription.personal_expense_account_name || 'Expense account'}
                {subscription.bill_name ? ` • Bill: ${subscription.bill_name}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onConfigure}
            aria-label={`Configure ${subscription.display_name}`}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 inline-flex items-center space-x-1"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Configure</span>
          </button>
        </div>

        {executeSuccess && (
          <div
            role="status"
            className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-start space-x-2"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <span>{executeSuccess}</span>
          </div>
        )}

        {executeError && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start space-x-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{executeError}</span>
          </div>
        )}

        <form onSubmit={handleExecute} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor={`${subscription.slug}-charge-date`}
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Charge Date
              </label>
              <input
                id={`${subscription.slug}-charge-date`}
                type="date"
                required
                value={chargeDate}
                onChange={(e) => handleChargeDateChange(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>

            <div>
              <label
                htmlFor={`${subscription.slug}-charge-time`}
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Charge Time
              </label>
              <input
                id={`${subscription.slug}-charge-time`}
                type="time"
                required
                value={chargeTime}
                onChange={(e) => setChargeTime(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs font-semibold text-slate-700">
                Billing Month &amp; Year
              </span>
              {isBillingPeriodManual ? (
                <button
                  type="button"
                  onClick={handleResetPeriod}
                  className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 inline-flex items-center space-x-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset suggestion</span>
                </button>
              ) : (
                <span className="text-[11px] text-slate-400">
                  Suggested ({subscription.default_month_offset === 0 ? 'same month' : '+1 month'})
                </span>
              )}
            </div>

            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => handleShiftPeriod(-1)}
                aria-label={`${subscription.display_name} previous billing month`}
                className="p-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <select
                aria-label={`${subscription.display_name} billing month`}
                value={billingMonth}
                onChange={(e) => {
                  setBillingMonth(Number(e.target.value));
                  setIsBillingPeriodManual(true);
                  setExecuteSuccess(null);
                }}
                className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold bg-white"
              >
                {ITALIAN_MONTHS.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <input
                type="number"
                aria-label={`${subscription.display_name} billing year`}
                min={2000}
                max={2100}
                value={billingYearInput}
                onChange={(e) => {
                  setBillingYearInput(e.target.value);
                  setIsBillingPeriodManual(true);
                  setExecuteSuccess(null);
                }}
                className="w-24 px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold text-center"
              />

              <button
                type="button"
                onClick={() => handleShiftPeriod(1)}
                aria-label={`${subscription.display_name} next billing month`}
                className="p-2 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {hasMixedCreditEnabled && (
            <div className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-sky-900">
                  {subscription.credit_asset_account_name || 'Credit Account'}
                </span>
                <span className="text-sky-800 font-medium">
                  {subscription.live_credit_balance_cents !== null
                    ? `Live balance: ${formatCents(subscription.live_credit_balance_cents)}`
                    : 'Live balance unavailable'}
                </span>
              </div>

              <div className="flex items-center space-x-2">
                <div className="flex-1">
                  <label
                    htmlFor={`${subscription.slug}-credit-used`}
                    className="block text-[11px] font-semibold text-slate-700 mb-1"
                  >
                    Credit Used ({subscription.currency_code})
                  </label>
                  <input
                    id={`${subscription.slug}-credit-used`}
                    type="text"
                    inputMode="decimal"
                    value={creditAmountInput}
                    onChange={(e) => {
                      setCreditAmountInput(e.target.value);
                      setCreditUserEdited(true);
                    }}
                    className="w-full px-3 py-1.5 border border-sky-300 bg-white rounded-lg text-sm font-semibold"
                  />
                </div>

                <div className="flex items-center space-x-1.5 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setCreditAmountInput('0.00');
                      setCreditUserEdited(true);
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-sky-300 bg-white hover:bg-sky-100 text-xs font-semibold text-sky-800"
                  >
                    0 €
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const available =
                        subscription.live_credit_balance_cents !== null
                          ? Math.max(0, subscription.live_credit_balance_cents)
                          : effectiveTotalCents;
                      const maxCredit = Math.min(available, effectiveTotalCents);
                      setCreditAmountInput(formatCentsInput(maxCredit));
                      setCreditUserEdited(true);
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
                  {formatCents(subscription.live_credit_balance_cents ?? 0)}).
                </div>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor={`${subscription.slug}-fallback-account`}
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              {hasMixedCreditEnabled ? 'Fallback Card / Asset Account' : 'Payment Card / Asset Account'}
            </label>
            <select
              id={`${subscription.slug}-fallback-account`}
              disabled={!cardNeeded || eligibleFallbackAccounts.length === 0}
              value={fallbackAssetAccountId ?? ''}
              onChange={(e) => {
                setFallbackAssetAccountId(e.target.value ? Number(e.target.value) : null);
                setFallbackUserEdited(true);
              }}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white disabled:bg-slate-100 disabled:text-slate-500"
            >
              {eligibleFallbackAccounts.length === 0 ? (
                <option value="">No eligible asset accounts</option>
              ) : (
                eligibleFallbackAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}
                  </option>
                ))
              )}
            </select>
            {!cardNeeded && (
              <p className="text-[11px] text-emerald-700 mt-1 font-medium">
                100% covered by credit — no card charge needed.
              </p>
            )}
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-3.5 py-2.5 bg-slate-50 flex items-center justify-between">
              <button
                type="button"
                aria-expanded={overridesOpen}
                onClick={() => setOverridesOpen((prev) => !prev)}
                className="flex items-center space-x-2 text-xs font-semibold text-slate-700 hover:text-slate-900"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                <span>This month only</span>
                {hasActiveOverrides && (
                  <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-bold">
                    Modified
                  </span>
                )}
                {overridesOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
                )}
              </button>
              {hasActiveOverrides && (
                <button
                  type="button"
                  onClick={resetOverrides}
                  className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"
                >
                  Reset overrides
                </button>
              )}
            </div>

            {overridesOpen && (
              <div className="p-3.5 border-t border-slate-200 space-y-3 bg-white">
                <p className="text-[11px] text-slate-500">
                  Temporary adjustments apply only to this posting and never change saved defaults.
                </p>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`${subscription.slug}-override-total`}
                      className="block text-[11px] font-semibold text-slate-700 mb-1"
                    >
                      Temporary Total (€)
                    </label>
                    <input
                      id={`${subscription.slug}-override-total`}
                      type="text"
                      inputMode="decimal"
                      placeholder={formatCentsInput(subscription.total_amount_cents)}
                      value={overrideTotalInput}
                      onChange={(e) => setOverrideTotalInput(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`${subscription.slug}-override-self-weight`}
                      className="block text-[11px] font-semibold text-slate-700 mb-1"
                    >
                      Your Shares (0 = skip)
                    </label>
                    <input
                      id={`${subscription.slug}-override-self-weight`}
                      type="number"
                      min={0}
                      step={1}
                      placeholder={String(subscription.self_weight)}
                      value={overrideSelfWeightInput}
                      onChange={(e) => setOverrideSelfWeightInput(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                </div>

                {subscription.members.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-600">
                      Member Shares (0 = skip this month)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {subscription.members.map((member) => (
                        <div
                          key={member.person_id}
                          className="flex items-center justify-between space-x-2 px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200"
                        >
                          <label
                            htmlFor={`${subscription.slug}-override-member-${member.person_id}`}
                            className="text-xs text-slate-700 truncate"
                          >
                            {member.display_name}
                          </label>
                          <input
                            id={`${subscription.slug}-override-member-${member.person_id}`}
                            type="number"
                            min={0}
                            step={1}
                            placeholder={String(member.weight)}
                            value={memberWeightOverrides[member.person_id] ?? ''}
                            onChange={(e) =>
                              setMemberWeightOverrides((prev) => ({
                                ...prev,
                                [member.person_id]: e.target.value,
                              }))
                            }
                            aria-label={`Monthly shares for ${member.display_name}`}
                            className="w-16 px-2 py-1 border border-slate-300 bg-white rounded-md text-xs text-center"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <LiveSplitPreview
            preview={preview}
            loading={previewLoading}
            error={previewError}
            allowDuplicate={allowDuplicate}
            onAllowDuplicateChange={setAllowDuplicate}
            onSelectRoundingTarget={(personId) => setRoundingOverride(personId)}
          />

          <button
            type="submit"
            disabled={!canSubmit}
            className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm transition flex items-center justify-center space-x-1.5"
          >
            <Send className="w-4 h-4" />
            <span>
              {executing
                ? 'Posting to Firefly...'
                : preview
                  ? `Post "${preview.description}"`
                  : `Post ${subscription.display_name}`}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};

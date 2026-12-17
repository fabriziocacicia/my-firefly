import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Music2,
  Send,
  Settings,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  SharedSubscription,
  SubscriptionPreviewResponse,
} from '../../types';
import { BillingPeriodControl } from './BillingPeriodControl';
import { LiveSplitPreview } from './LiveSplitPreview';
import { MixedCreditControl } from './MixedCreditControl';
import { MonthlyOverridesPanel } from './MonthlyOverridesPanel';
import {
  buildPreviewRequest,
  formatCents,
  formatCentsInput,
  getCurrentTimeString,
  getErrorMessage,
  getTodayDateString,
  shiftBillingMonth,
  suggestBillingMonth,
} from './subscriptionUtils';

export interface SharedSubscriptionLogModalProps {
  subscription: SharedSubscription;
  assetAccounts: FireflyAssetAccount[];
  assetAccountsLoading?: boolean;
  assetAccountsError?: string | null;
  onClose: () => void;
  onConfigure: () => void;
  onExecuted: () => Promise<void> | void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function computeSuggestedCreditInput(sub: SharedSubscription): string {
  if (!sub.supports_mixed_credit || sub.credit_asset_account_id === null) {
    return '0.00';
  }
  const available = Math.max(0, sub.live_credit_balance_cents ?? 0);
  return formatCentsInput(Math.min(available, Math.max(0, sub.total_amount_cents)));
}

function resolveDefaultFallbackId(
  sub: SharedSubscription,
  accounts: FireflyAssetAccount[]
): number | null {
  if (
    sub.last_fallback_asset_account_id !== null &&
    accounts.some((a) => a.id === sub.last_fallback_asset_account_id)
  ) {
    return sub.last_fallback_asset_account_id;
  }
  return accounts[0]?.id ?? null;
}

export const SharedSubscriptionLogModal: React.FC<SharedSubscriptionLogModalProps> = ({
  subscription,
  assetAccounts,
  assetAccountsLoading = false,
  assetAccountsError = null,
  onClose,
  onConfigure,
  onExecuted,
}) => {
  const titleId = useId();
  const formId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const chargeDateInputRef = useRef<HTMLInputElement>(null);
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

  const [fallbackAssetAccountId, setFallbackAssetAccountId] = useState<number | null>(() =>
    resolveDefaultFallbackId(subscription, eligibleFallbackAccounts)
  );
  const [fallbackUserEdited, setFallbackUserEdited] = useState(false);

  const [overridesOpen, setOverridesOpen] = useState(false);
  const [overrideTotalInput, setOverrideTotalInput] = useState('');
  const [overrideSelfWeightInput, setOverrideSelfWeightInput] = useState('');
  const [memberWeightOverrides, setMemberWeightOverrides] = useState<Record<number, string>>({});
  const [roundingOverride, setRoundingOverride] = useState<number | null | undefined>(undefined);

  const [preview, setPreview] = useState<SubscriptionPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeSuccess, setExecuteSuccess] = useState<string | null>(null);

  const previewAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    chargeDateInputRef.current?.focus();
    return () => {
      previousFocus?.focus?.();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !executing) {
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
  }, [onClose, executing]);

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

  const applySuggestedPeriod = (dateStr: string) => {
    const suggested = suggestBillingMonth(dateStr, subscription.default_month_offset);
    setBillingMonth(suggested.month);
    setBillingYearInput(String(suggested.year));
  };

  const handleChargeDateChange = (nextDate: string) => {
    setChargeDate(nextDate);
    setExecuteSuccess(null);
    if (!isBillingPeriodManual) {
      applySuggestedPeriod(nextDate);
    }
  };

  const handleShiftPeriod = (delta: number) => {
    const parsedYear = /^\d{4}$/.test(billingYearInput.trim())
      ? Number(billingYearInput.trim())
      : NaN;
    const baseYear =
      Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
        ? parsedYear
        : new Date().getFullYear();
    const shifted = shiftBillingMonth(billingMonth, baseYear, delta);
    setBillingMonth(shifted.month);
    setBillingYearInput(String(shifted.year));
    setIsBillingPeriodManual(true);
    setExecuteSuccess(null);
  };

  const handleResetPeriod = () => {
    applySuggestedPeriod(chargeDate);
    setIsBillingPeriodManual(false);
    setExecuteSuccess(null);
  };

  useEffect(() => {
    setAllowDuplicate(false);
  }, [subscription.slug, billingMonth, billingYearInput, chargeDate]);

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

  const {
    payload: requestPayload,
    validationError,
    deferringAccountsLoad,
    effectiveTotalCents,
    parsedCreditCents,
    cardNeeded,
    hasMixedCreditEnabled,
  } = buildPreviewRequest({
    subscription,
    chargeDate,
    chargeTime,
    billingMonth,
    billingYearInput,
    creditAmountInput,
    fallbackAssetAccountId,
    assetAccountsLoading,
    assetAccountsError,
    overrideTotalInput,
    overrideSelfWeightInput,
    memberWeightOverrides,
    roundingOverride,
  });

  const payloadKey = requestPayload ? JSON.stringify(requestPayload) : '';

  useEffect(() => {
    if (!subscription.is_configured) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    if (deferringAccountsLoad) {
      previewAbortRef.current?.abort();
      setPreviewError(null);
      setPreviewLoading(true);
      return;
    }

    if (validationError || !requestPayload) {
      previewAbortRef.current?.abort();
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
  const totalSharesCount =
    subscription.self_weight +
    subscription.members.reduce((sum, member) => sum + member.weight, 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && !executing) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <div className={`p-2 rounded-xl shrink-0 ${iconBgClass}`}>
              <ServiceIcon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-base font-bold text-slate-900 truncate">
                Log {subscription.display_name} Payment
              </h3>
              <p className="text-xs text-slate-500 truncate mt-0.5">
                {formatCents(subscription.total_amount_cents)} / mo • {totalSharesCount} shares •{' '}
                {subscription.personal_expense_account_name || 'Expense account'}
                {subscription.bill_name ? ` • Bill: ${subscription.bill_name}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2 shrink-0">
            <button
              type="button"
              onClick={onConfigure}
              disabled={executing}
              aria-label={`Configure ${subscription.display_name} from payment modal`}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center space-x-1"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Configure</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={executing}
              aria-label={`Close ${subscription.display_name} payment modal`}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form
          id={formId}
          noValidate
          onSubmit={handleExecute}
          className="flex-1 overflow-y-auto px-6 py-5 space-y-5"
        >
          {executeSuccess && (
            <div
              role="status"
              className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-start space-x-2"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{executeSuccess}</span>
            </div>
          )}

          {executeError && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start space-x-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{executeError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Payment Inputs & Overrides */}
            <div className="lg:col-span-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={`${subscription.slug}-charge-date`}
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Charge Date
                  </label>
                  <input
                    ref={chargeDateInputRef}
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

              <BillingPeriodControl
                displayName={subscription.display_name}
                defaultMonthOffset={subscription.default_month_offset}
                billingMonth={billingMonth}
                billingYearInput={billingYearInput}
                isManual={isBillingPeriodManual}
                onShift={handleShiftPeriod}
                onMonthChange={(nextMonth) => {
                  setBillingMonth(nextMonth);
                  setIsBillingPeriodManual(true);
                  setExecuteSuccess(null);
                }}
                onYearChange={(nextYearInput) => {
                  setBillingYearInput(nextYearInput);
                  setIsBillingPeriodManual(true);
                  setExecuteSuccess(null);
                }}
                onReset={handleResetPeriod}
              />

              {hasMixedCreditEnabled && (
                <MixedCreditControl
                  slug={subscription.slug}
                  currencyCode={subscription.currency_code}
                  creditAccountName={subscription.credit_asset_account_name}
                  liveCreditBalanceCents={subscription.live_credit_balance_cents}
                  effectiveTotalCents={effectiveTotalCents}
                  creditAmountInput={creditAmountInput}
                  parsedCreditCents={parsedCreditCents}
                  onChangeCreditInput={(nextInput) => {
                    setCreditAmountInput(nextInput);
                    setCreditUserEdited(true);
                  }}
                />
              )}

              <div>
                <label
                  htmlFor={`${subscription.slug}-fallback-account`}
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  {hasMixedCreditEnabled
                    ? 'Fallback Card / Asset Account'
                    : 'Payment Card / Asset Account'}
                </label>
                <select
                  id={`${subscription.slug}-fallback-account`}
                  disabled={!cardNeeded || eligibleFallbackAccounts.length === 0}
                  value={fallbackAssetAccountId ?? ''}
                  onChange={(e) => {
                    setFallbackAssetAccountId(
                      e.target.value ? Number(e.target.value) : null
                    );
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

              <MonthlyOverridesPanel
                slug={subscription.slug}
                totalAmountCents={subscription.total_amount_cents}
                selfWeight={subscription.self_weight}
                members={subscription.members}
                isOpen={overridesOpen}
                hasActiveOverrides={hasActiveOverrides}
                overrideTotalInput={overrideTotalInput}
                overrideSelfWeightInput={overrideSelfWeightInput}
                memberWeightOverrides={memberWeightOverrides}
                onToggleOpen={() => setOverridesOpen((prev) => !prev)}
                onReset={resetOverrides}
                onOverrideTotalChange={setOverrideTotalInput}
                onOverrideSelfWeightChange={setOverrideSelfWeightInput}
                onOverrideMemberWeightChange={(personId, val) =>
                  setMemberWeightOverrides((prev) => ({ ...prev, [personId]: val }))
                }
              />
            </div>

            {/* Right Column: Live Split & Firefly Preview */}
            <div className="lg:col-span-7">
              <LiveSplitPreview
                preview={preview}
                loading={previewLoading}
                error={previewError}
                allowDuplicate={allowDuplicate}
                onAllowDuplicateChange={setAllowDuplicate}
                onSelectRoundingTarget={(personId) => setRoundingOverride(personId)}
              />
            </div>
          </div>
        </form>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600 font-medium">
            {preview ? (
              <span>
                <strong className="text-slate-900">{preview.description}</strong> •{' '}
                <span className="tabular-nums">{formatCents(preview.total_amount_cents)}</span> •{' '}
                {preview.planned_transactions.length === 1
                  ? '1 Firefly transaction'
                  : `${preview.planned_transactions.length} Firefly transactions`}
              </span>
            ) : (
              <span>
                {subscription.display_name} • {formatCents(subscription.total_amount_cents)} / mo
              </span>
            )}
          </div>
          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={onClose}
              disabled={executing}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              form={formId}
              disabled={!canSubmit}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition inline-flex items-center space-x-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {executing
                  ? 'Posting to Firefly...'
                  : preview
                    ? `Post "${preview.description}"`
                    : `Post ${subscription.display_name}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

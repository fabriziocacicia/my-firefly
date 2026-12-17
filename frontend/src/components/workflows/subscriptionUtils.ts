import {
  AssetAccountType,
  FireflyAssetAccount,
  MonthlyMemberOverride,
  Person,
  PersonAccountLink,
  SharedSubscription,
  SubscriptionPreviewRequest,
} from '../../types';
import type { PortalSelectOption } from '../common/PortalSelect';

const ASSET_TYPE_LABELS: Record<AssetAccountType, string> = {
  digital_credit: 'Digital Credit',
  bank_account: 'Bank Account',
  cash: 'Cash',
  meal_voucher: 'Meal Voucher',
  investment_account: 'Investment',
  standard: 'Standard',
};

export function formatAssetAccountOptions(
  accounts: FireflyAssetAccount[],
  options?: { prioritizeDigitalCredit?: boolean }
): PortalSelectOption[] {
  const ordered = options?.prioritizeDigitalCredit
    ? [
        ...accounts.filter((acc) => acc.asset_type === 'digital_credit'),
        ...accounts.filter((acc) => acc.asset_type !== 'digital_credit'),
      ]
    : accounts;

  return ordered.map((acc) => {
    const typeLabel = ASSET_TYPE_LABELS[acc.asset_type] ?? 'Asset Account';
    const statusSuffix = acc.active === false ? ' • Inactive' : '';
    const parsedBalance = Number(acc.current_balance);
    const hasBalance =
      acc.current_balance !== undefined &&
      acc.current_balance !== null &&
      acc.current_balance !== '' &&
      Number.isFinite(parsedBalance);
    return {
      value: String(acc.id),
      label: acc.name,
      description: `${typeLabel}${statusSuffix}`,
      badge: hasBalance ? formatCents(Math.round(parsedBalance * 100)) : undefined,
      badgeTone: hasBalance && parsedBalance > 0 ? 'emerald' : 'slate',
      keywords: `${typeLabel} ${acc.currency_code ?? ''} ${acc.id}`,
    };
  });
}

export const ITALIAN_MONTHS = [
  'Gennaio',
  'Febbraio',
  'Marzo',
  'Aprile',
  'Maggio',
  'Giugno',
  'Luglio',
  'Agosto',
  'Settembre',
  'Ottobre',
  'Novembre',
  'Dicembre',
] as const;

export function shiftBillingMonth(
  month: number,
  year: number,
  delta: number
): { month: number; year: number } {
  const zeroBasedTotal = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(zeroBasedTotal / 12);
  const nextMonth = (((zeroBasedTotal % 12) + 12) % 12) + 1;
  return { month: nextMonth, year: nextYear };
}

export function suggestBillingMonth(
  chargeDateStr: string,
  offset: number
): { month: number; year: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(chargeDateStr.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month >= 1 && month <= 12 && year >= 2000 && year <= 2100) {
      return shiftBillingMonth(month, year, offset);
    }
  }
  const now = new Date();
  return shiftBillingMonth(now.getMonth() + 1, now.getFullYear(), offset);
}

export function formatCents(cents: number, currencySymbol = '€'): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${currencySymbol}${(abs / 100).toFixed(2)}`;
}

export function formatCentsInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function parseEuroInputToCents(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized || !/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return Math.round(parsed * 100);
}

export function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentTimeString(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

export function getPersonLiabilityForCurrency(
  person: Person,
  currencyCode: string
): PersonAccountLink | null {
  const targetCurrency = currencyCode.trim().toUpperCase() || 'EUR';
  return (
    person.accounts.find(
      (acc) =>
        acc.account_type === 'liability' &&
        (acc.currency_code || '').trim().toUpperCase() === targetCurrency
    ) ?? null
  );
}

export interface BuildPreviewRequestParams {
  subscription: SharedSubscription;
  chargeDate: string;
  chargeTime: string;
  billingMonth: number;
  billingYearInput: string;
  creditAmountInput: string;
  fallbackAssetAccountId: number | null;
  assetAccountsLoading: boolean;
  assetAccountsError: string | null;
  overrideTotalInput: string;
  overrideSelfWeightInput: string;
  memberWeightOverrides: Record<number, string>;
  roundingOverride: number | null | undefined;
}

export interface BuildPreviewRequestResult {
  payload: SubscriptionPreviewRequest | null;
  validationError: string | null;
  deferringAccountsLoad: boolean;
  effectiveTotalCents: number;
  effectiveCreditCents: number;
  parsedCreditCents: number | null;
  cardNeeded: boolean;
  hasMixedCreditEnabled: boolean;
}

export function buildPreviewRequest(
  params: BuildPreviewRequestParams
): BuildPreviewRequestResult {
  const {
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
  } = params;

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

  const fail = (
    validationError: string | null,
    deferringAccountsLoad = false
  ): BuildPreviewRequestResult => ({
    payload: null,
    validationError,
    deferringAccountsLoad,
    effectiveTotalCents,
    effectiveCreditCents,
    parsedCreditCents,
    cardNeeded,
    hasMixedCreditEnabled,
  });

  if (!/^\d{4}-\d{2}-\d{2}$/.test(chargeDate)) {
    return fail('Choose a valid charge date.');
  }
  if (!/^\d{2}:\d{2}$/.test(chargeTime)) {
    return fail('Choose a valid charge time.');
  }
  const trimmedYear = billingYearInput.trim();
  const parsedBillingYear = /^\d{4}$/.test(trimmedYear) ? Number(trimmedYear) : NaN;
  if (!Number.isInteger(parsedBillingYear) || parsedBillingYear < 2000 || parsedBillingYear > 2100) {
    return fail('Billing year must be between 2000 and 2100.');
  }
  if (overrideTotalInput.trim() !== '') {
    if (parsedOverrideTotalCents === null || parsedOverrideTotalCents < 1) {
      return fail('One-off monthly total must be greater than €0.00.');
    }
  }
  if (effectiveTotalCents < 1) {
    return fail('Total monthly amount must be > €0.00.');
  }

  let overrideSelfWeight: number | null = null;
  if (overrideSelfWeightInput.trim() !== '') {
    const parsed = Number(overrideSelfWeightInput);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return fail('One-off self shares must be an integer >= 0.');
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
        return fail(`One-off shares for ${member.display_name} must be an integer >= 0.`);
      }
      fullMemberOverrides.push({ person_id: member.person_id, weight: parsed });
    } else if (hasAnyMemberOverride) {
      fullMemberOverrides.push({ person_id: member.person_id, weight: member.weight });
    }
  }

  if (hasMixedCreditEnabled) {
    if (parsedCreditCents === null) {
      return fail('Enter a valid Apple Credit amount.');
    }
    if (parsedCreditCents > effectiveTotalCents) {
      return fail(
        `Apple Credit used (${formatCents(parsedCreditCents)}) cannot exceed total (${formatCents(
          effectiveTotalCents
        )}).`
      );
    }
  }

  if (cardNeeded && fallbackAssetAccountId === null) {
    if (assetAccountsLoading) {
      return fail(null, true);
    }
    return fail(assetAccountsError || 'Select a payment card / fallback asset account.');
  }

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
    return fail('At least one participant must have shares > 0.');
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

  return {
    payload,
    validationError: null,
    deferringAccountsLoad: false,
    effectiveTotalCents,
    effectiveCreditCents,
    parsedCreditCents,
    cardNeeded,
    hasMixedCreditEnabled,
  };
}

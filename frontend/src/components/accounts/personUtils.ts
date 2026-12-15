import { Person, PersonAccountType } from '../../types';

export interface PersonAccountTypeMeta {
  shortLabel: string;
  badgeClass: string;
  sectionLabel: string;
  emptyText: string;
  placeholder: string;
}

export const PERSON_ACCOUNT_TYPE_ORDER: readonly PersonAccountType[] = [
  'expense',
  'liability',
  'revenue',
];

export const PERSON_ACCOUNT_TYPE_META: Record<PersonAccountType, PersonAccountTypeMeta> = {
  expense: {
    shortLabel: 'Expense',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    sectionLabel: 'Expense Accounts',
    emptyText: 'No expense accounts linked yet.',
    placeholder: 'Select expense account...',
  },
  liability: {
    shortLabel: 'IOU',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    sectionLabel: 'IOU Liability Accounts',
    emptyText: 'No IOU liability accounts linked yet.',
    placeholder: 'Select IOU liability account...',
  },
  revenue: {
    shortLabel: 'Margins',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    sectionLabel: 'Margins Revenue Accounts',
    emptyText: 'No Margins revenue accounts linked yet.',
    placeholder: 'Select Margins revenue account...',
  },
};

export function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = raw?.trim().toUpperCase();
  return cleaned || 'EUR';
}

export function normalizePersonName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function hasExpenseSlotConflict(
  person: Person,
  currencyCode?: string | null,
  excludeAccountId?: number
): boolean {
  const targetCurrency = normalizeCurrencyCode(currencyCode);
  return person.accounts.some(
    (acc) =>
      acc.account_type === 'expense' &&
      normalizeCurrencyCode(acc.currency_code) === targetCurrency &&
      acc.firefly_account_id !== excludeAccountId
  );
}

export function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

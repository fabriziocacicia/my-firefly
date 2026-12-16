import { Person, PersonAccountLink } from '../../types';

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

export function getItalianMonthName(month: number): string {
  const index = Math.min(11, Math.max(0, Math.trunc(month) - 1));
  return ITALIAN_MONTHS[index];
}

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

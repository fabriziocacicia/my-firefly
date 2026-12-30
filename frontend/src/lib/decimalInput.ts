export interface ParseDecimalOptions {
  allowNegative?: boolean;
}

const NON_NEGATIVE_DECIMAL_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;
const SIGNED_DECIMAL_RE = /^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;

/**
 * Parse a user-entered decimal string accepting either '.' or ',' as the
 * single decimal separator (so iOS Italian decimal keypads and desktop keyboards
 * both work, including intermediate trailing-separator states like "15,").
 * Rejects empty strings, bare separators ("." / ","), multiple separators
 * ("1.234,56" / "15,5,2"), and non-numeric text.
 */
export function parseDecimalInput(
  raw: string,
  options?: ParseDecimalOptions
): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const pattern = options?.allowNegative
    ? SIGNED_DECIMAL_RE
    : NON_NEGATIVE_DECIMAL_RE;
  if (!pattern.test(trimmed)) return null;
  const parsed = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(parsed)) return null;
  return parsed === 0 ? 0 : parsed;
}

export function parseMoneyInput(raw: string): number | null {
  if (/[.,]\d{3}/.test(raw)) return null;
  const value = parseDecimalInput(raw);
  return value !== null && Number.isSafeInteger(Math.round(value * 100)) ? value : null;
}

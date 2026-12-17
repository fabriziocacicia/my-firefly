import { describe, expect, it } from 'bun:test';
import {
  formatCents,
  formatCentsInput,
  getErrorMessage,
  parseEuroInputToCents,
  shiftBillingMonth,
  suggestBillingMonth,
} from './subscriptionUtils';

describe('subscriptionUtils', () => {
  it('parses euro inputs with dot or comma separators cleanly', () => {
    expect(parseEuroInputToCents('9,99')).toBe(999);
    expect(parseEuroInputToCents(' 20.99 ')).toBe(2099);
    expect(parseEuroInputToCents('10')).toBe(1000);
    expect(parseEuroInputToCents('10.5')).toBe(1050);
    expect(parseEuroInputToCents('0.00')).toBe(0);
    expect(parseEuroInputToCents('')).toBeNull();
    expect(parseEuroInputToCents('-5.00')).toBeNull();
    expect(parseEuroInputToCents('10.999')).toBeNull();
    expect(parseEuroInputToCents('abc')).toBeNull();
  });

  it('formats cents for display and input fields including negative values', () => {
    expect(formatCents(2099)).toBe('€20.99');
    expect(formatCents(-250)).toBe('-€2.50');
    expect(formatCents(0)).toBe('€0.00');
    expect(formatCentsInput(550)).toBe('5.50');
  });

  it('handles Dec->Jan and Jan->Dec billing month shifts and invalid date fallback', () => {
    expect(suggestBillingMonth('2026-12-28', 0)).toEqual({ month: 12, year: 2026 });
    expect(suggestBillingMonth('2026-12-28', 1)).toEqual({ month: 1, year: 2027 });
    expect(shiftBillingMonth(1, 2027, -1)).toEqual({ month: 12, year: 2026 });
    expect(shiftBillingMonth(12, 2026, 1)).toEqual({ month: 1, year: 2027 });

    const fallback = suggestBillingMonth('not-a-date', 0);
    expect(fallback.month).toBeGreaterThanOrEqual(1);
    expect(fallback.month).toBeLessThanOrEqual(12);
    expect(fallback.year).toBeGreaterThanOrEqual(2000);
  });

  it('extracts Error messages safely', () => {
    expect(getErrorMessage(new Error('Boom'), 'Fallback')).toBe('Boom');
    expect(getErrorMessage(new Error('   '), 'Fallback')).toBe('Fallback');
    expect(getErrorMessage('string error', 'Fallback')).toBe('Fallback');
  });
});

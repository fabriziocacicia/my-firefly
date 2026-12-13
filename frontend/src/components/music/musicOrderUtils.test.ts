import { describe, expect, it } from 'bun:test';
import {
  allocateCents,
  formatEurCents,
  formatPriceInput,
  parseEurToCents,
  resolveSubmitGroupTitle,
} from './musicOrderUtils';

describe('musicOrderUtils', () => {
  it('parses EUR inputs into integer cents and rejects invalid or negative values', () => {
    expect(parseEurToCents('2.44')).toBe(244);
    expect(parseEurToCents('1,98')).toBe(198);
    expect(parseEurToCents('€10')).toBe(1000);
    expect(parseEurToCents(' 0.99 ')).toBe(99);
    expect(parseEurToCents('0')).toBe(0);
    expect(parseEurToCents('-1.00')).toBeNull();
    expect(parseEurToCents('')).toBeNull();
    expect(parseEurToCents('abc')).toBeNull();
  });

  it('formats cents cleanly as currency and editable price strings', () => {
    expect(formatEurCents(244)).toBe('€2.44');
    expect(formatEurCents(0)).toBe('€0.00');
    expect(formatPriceInput(244)).toBe('2.44');
    expect(formatPriceInput(5)).toBe('0.05');
  });

  it('allocates cents evenly and proportionally with exact sum', () => {
    expect(allocateCents(301, [1, 1])).toEqual([151, 150]);

    const tx = allocateCents(2438, Array(14).fill(224));
    expect(tx.reduce((a, b) => a + b, 0)).toBe(2438);
    expect(tx.filter((c) => c === 175)).toHaveLength(2);
    expect(tx.filter((c) => c === 174)).toHaveLength(12);

    const bpWeights = Array.from({ length: 26 }, (_, i) => (i >= 13 && i <= 17 ? 149 : 150));
    const bp = allocateCents(4752, bpWeights);
    expect(bp.reduce((a, b) => a + b, 0)).toBe(4752);

    // Zero weights fall back to equal split
    expect(allocateCents(10, [0, 0, 0])).toEqual([4, 3, 3]);
  });

  it('resolves group_title to null for 1 track and "Acquisto tracce" for >= 2 tracks unless overridden', () => {
    expect(resolveSubmitGroupTitle('', 1)).toBeNull();
    expect(resolveSubmitGroupTitle('   ', 1)).toBeNull();
    expect(resolveSubmitGroupTitle('Custom Album Order', 1)).toBe('Custom Album Order');
    expect(resolveSubmitGroupTitle('', 2)).toBe('Acquisto tracce');
    expect(resolveSubmitGroupTitle('  ', 5)).toBe('Acquisto tracce');
    expect(resolveSubmitGroupTitle('Weekend Crate', 3)).toBe('Weekend Crate');
  });
});

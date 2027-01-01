import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { MAX_VOUCHERS_PER_PURCHASE } from '../../lib/voucherLimits';
import { computeMealVoucherSplit } from './MealVoucherCalculator';

describe('computeMealVoucherSplit', () => {
  it('clamps negative ticket counts to 0 and keeps card remainder equal to cart total', () => {
    const res = computeMealVoucherSplit(23.8, 5.2, -2, 7);
    expect(res.count).toBe(0);
    expect(res.voucherAmount).toBe(0);
    expect(res.cardRemainder).toBe(23.8);
    expect(res.maxFitCount).toBe(4);
  });

  it('caps voucher amount at cart total when count exceeds total', () => {
    const res = computeMealVoucherSplit(12.0, 5.16, 5, 10);
    expect(res.maxFitCount).toBe(2);
    expect(res.voucherAmount).toBe(12.0);
    expect(res.cardRemainder).toBe(0);
  });

  it('caps count and maxFitCount at 8 vouchers per purchase even when balance or total allow more', () => {
    expect(computeMealVoucherSplit(100, 5.16, 10, 20)).toEqual({
      count: 8,
      maxFitCount: 8,
      voucherAmount: 41.28,
      cardRemainder: 58.72,
    });
    expect(computeMealVoucherSplit(516, 5.16, 12, null)).toEqual({
      count: 8,
      maxFitCount: 8,
      voucherAmount: 41.28,
      cardRemainder: 474.72,
    });
  });

  it('preserves conservation, non-negativity, and max-8 cap across arbitrary totals, values, and counts', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 1, max: 2_000 }),
        fc.integer({ min: -50, max: 200 }),
        fc.option(fc.integer({ min: 0, max: 50 }), { nil: null }),
        (totalCents, unitCents, rawCount, usable) => {
          const total = totalCents / 100;
          const unitValue = unitCents / 100;
          const res = computeMealVoucherSplit(total, unitValue, rawCount, usable);

          expect(res.count).toBeGreaterThanOrEqual(0);
          expect(res.count).toBeLessThanOrEqual(MAX_VOUCHERS_PER_PURCHASE);
          expect(res.maxFitCount).toBeGreaterThanOrEqual(0);
          expect(res.maxFitCount).toBeLessThanOrEqual(MAX_VOUCHERS_PER_PURCHASE);
          expect(res.voucherAmount).toBeGreaterThanOrEqual(0);
          expect(res.voucherAmount).toBeLessThanOrEqual(total);
          expect(res.voucherAmount).toBeLessThanOrEqual(
            Math.min(total, MAX_VOUCHERS_PER_PURCHASE * unitValue) + 1e-9
          );
          expect(res.cardRemainder).toBeGreaterThanOrEqual(0);
          expect(Math.round((res.voucherAmount + res.cardRemainder) * 100)).toBe(totalCents);
          if (usable !== null) {
            expect(res.maxFitCount).toBeLessThanOrEqual(usable);
          }
        }
      ),
      { numRuns: 200 }
    );
  });
});

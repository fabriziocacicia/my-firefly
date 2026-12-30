import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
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

  it('preserves conservation and non-negativity across arbitrary totals, values, and counts', () => {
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
          expect(res.maxFitCount).toBeGreaterThanOrEqual(0);
          expect(res.voucherAmount).toBeGreaterThanOrEqual(0);
          expect(res.voucherAmount).toBeLessThanOrEqual(total);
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

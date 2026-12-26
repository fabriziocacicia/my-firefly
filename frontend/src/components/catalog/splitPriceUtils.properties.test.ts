import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  computeNormalizedUnitPrice,
  computeQuantityFromUnitPrice,
  formatQuantityInput,
  getNormalizedUnitSuffix,
} from './splitPriceUtils';

describe('splitPriceUtils properties', () => {
  test('computeNormalizedUnitPrice returns null iff price or total units are non-positive or non-finite', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(NaN, Infinity, -Infinity),
          fc.double({ min: -100, max: 0, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 1e-3, max: 1000, noNaN: true, noDefaultInfinity: true })
        ),
        fc.oneof(
          fc.constantFrom(NaN, Infinity, -Infinity),
          fc.double({ min: -100, max: 0, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 1e-3, max: 1000, noNaN: true, noDefaultInfinity: true })
        ),
        fc.constantFrom('g', 'gr', 'kg', 'ml', 'l', 'pcs'),
        fc.oneof(
          fc.double({ min: -5, max: 0, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 1e-3, max: 50, noNaN: true, noDefaultInfinity: true })
        ),
        (price, qty, unit, pkg) => {
          const effPkg = pkg > 0 ? pkg : 1;
          const totalUnits = qty * effPkg;
          const res = computeNormalizedUnitPrice(price, qty, unit, pkg);
          if (
            !Number.isFinite(price) ||
            !Number.isFinite(totalUnits) ||
            price <= 0 ||
            totalUnits <= 0
          ) {
            expect(res).toBeNull();
          } else {
            expect(res).not.toBeNull();
            expect(Number.isFinite(res!)).toBe(true);
            expect(res!).toBeGreaterThanOrEqual(0);
          }
        }
      )
    );
  });

  test('computeNormalizedUnitPrice satisfies metric unit equivalence and monotonicity', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.05, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.05, max: 50, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
        (price, priceDelta, baseQty, qtyDelta) => {
          const asKg = computeNormalizedUnitPrice(price, baseQty, 'kg', 1);
          const asG = computeNormalizedUnitPrice(price, baseQty * 1000, 'g', 1);
          expect(asKg).not.toBeNull();
          expect(asG).not.toBeNull();
          expect(Math.abs(asKg! - asG!)).toBeLessThanOrEqual(0.001);

          const asL = computeNormalizedUnitPrice(price, baseQty, 'l', 1);
          const asMl = computeNormalizedUnitPrice(price, baseQty * 1000, 'ml', 1);
          expect(Math.abs(asL! - asMl!)).toBeLessThanOrEqual(0.001);

          const higherPrice = computeNormalizedUnitPrice(price + priceDelta, baseQty, 'kg', 1);
          const higherQty = computeNormalizedUnitPrice(price, baseQty + qtyDelta, 'kg', 1);
          expect(higherPrice!).toBeGreaterThanOrEqual(asKg!);
          expect(higherQty!).toBeLessThanOrEqual(asKg!);
        }
      )
    );
  });

  test('computeNormalizedUnitPrice and computeQuantityFromUnitPrice approximate inverse round-trip', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 20, max: 5000 }),
        fc.constantFrom('g', 'ml'),
        fc.integer({ min: 1, max: 5 }),
        (price, qty, unit, pkg) => {
          const unitPrice = computeNormalizedUnitPrice(price, qty, unit, pkg);
          if (unitPrice === null || unitPrice < 0.05) return;
          const recovered = computeQuantityFromUnitPrice(price, unitPrice, unit, pkg);
          expect(recovered).not.toBeNull();
          const tol = Math.max(2, Math.ceil(qty * 0.02));
          expect(Math.abs(recovered! - qty)).toBeLessThanOrEqual(tol);
        }
      )
    );

    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.2, max: 50, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom('kg', 'l', 'pcs'),
        fc.integer({ min: 1, max: 5 }),
        (price, qty, unit, pkg) => {
          const unitPrice = computeNormalizedUnitPrice(price, qty, unit, pkg);
          if (unitPrice === null || unitPrice < 0.05) return;
          const recovered = computeQuantityFromUnitPrice(price, unitPrice, unit, pkg);
          expect(recovered).not.toBeNull();
          const tol = Math.max(0.01, qty * 0.02);
          expect(Math.abs(recovered! - qty)).toBeLessThanOrEqual(tol);
        }
      )
    );

    expect(computeQuantityFromUnitPrice(0, 5, 'g')).toBeNull();
    expect(computeQuantityFromUnitPrice(5, 0, 'g')).toBeNull();
    expect(computeQuantityFromUnitPrice(NaN, 5, 'kg')).toBeNull();
    expect(computeQuantityFromUnitPrice(5, Infinity, 'l')).toBeNull();
  });

  test('formatQuantityInput and getNormalizedUnitSuffix are safe across arbitrary inputs', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(null, undefined, NaN, Infinity, -Infinity),
          fc.double({ min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true })
        ),
        fc.string({ maxLength: 10 }),
        (qty, unit) => {
          const formatted = formatQuantityInput(qty, unit);
          if (qty === null || qty === undefined || !Number.isFinite(qty)) {
            expect(formatted).toBe('');
          } else {
            expect(formatted.includes('NaN')).toBe(false);
            expect(formatted.includes('Infinity')).toBe(false);
          }
          expect(['/ kg', '/ L', '/ pc']).toContain(getNormalizedUnitSuffix(unit));
        }
      )
    );
  });
});

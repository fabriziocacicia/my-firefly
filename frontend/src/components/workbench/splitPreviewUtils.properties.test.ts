import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { DraftReceiptItem, PaymentMode, SaleMode } from '../../types';
import {
  buildDefaultGroupTitle,
  computeSplitPreview,
  describeGroupTitleTargets,
} from './splitPreviewUtils';

const draftItemArb = fc
  .record({
    product_id: fc.integer({ min: 1, max: 1000 }),
    sale_mode: fc.constantFrom<SaleMode>('packaged', 'loose_weight'),
    quantity: fc.integer({ min: 1, max: 5 }),
    line_total_cents: fc.integer({ min: -500, max: 20000 }),
  })
  .map(
    (r, idx): DraftReceiptItem => ({
      temp_id: `tmp-${r.product_id}-${idx}`,
      product_id: r.product_id,
      product_name: `Product ${r.product_id}`,
      sale_mode: r.sale_mode,
      quantity: r.quantity,
      unit: r.sale_mode === 'loose_weight' ? 'kg' : 'pcs',
      package_size: 1,
      paid_price: Math.max(0, r.line_total_cents / 100),
      line_total: r.line_total_cents / 100,
      is_discount: false,
    })
  );

function expectedUnitCount(items: DraftReceiptItem[]): number {
  return items.reduce((sum, item) => {
    if (item.line_total <= 0) return sum;
    if ((item.sale_mode ?? 'packaged') === 'loose_weight') return sum + 1;
    return sum + Math.max(1, Math.round(item.quantity));
  }, 0);
}

describe('splitPreviewUtils properties', () => {
  test('mirrors backend split expansion and voucher boundary counts', () => {
    fc.assert(
      fc.property(
        fc.array(draftItemArb, { maxLength: 10 }),
        fc.constantFrom<PaymentMode>('single', 'split_vouchers'),
        fc.integer({ min: 0, max: 10 }),
        fc.constantFrom(0, 5.16, 7.0, 8.0, 10.0),
        fc.constantFrom<'exact' | 'discounted' | 'zero' | 'tiny'>(
          'exact',
          'discounted',
          'zero',
          'tiny'
        ),
        (items, paymentMode, voucherCount, voucherUnitValue, sumMode) => {
          const units = expectedUnitCount(items);
          const rawSumCents = items.reduce(
            (sum, i) => (i.line_total > 0 ? sum + Math.max(1, Math.round(i.line_total * 100)) : sum),
            0
          );

          let calculatedSum = rawSumCents / 100;
          if (sumMode === 'zero') {
            calculatedSum = 0;
          } else if (sumMode === 'tiny') {
            calculatedSum = Math.max(0, units - 1) / 100;
          } else if (sumMode === 'discounted') {
            calculatedSum = Math.max(units, Math.floor(rawSumCents * 0.8)) / 100;
          }

          const result = computeSplitPreview({
            items,
            calculatedSum,
            paymentMode,
            voucherCount,
            voucherUnitValue,
          });

          expect(result.paymentMode).toBe(paymentMode);

          if (units === 0) {
            expect(result.singleSplits).toBe(0);
            expect(result.voucherSplits).toBe(0);
            expect(result.cardSplits).toBe(0);
            expect(result.hasMultiSplitTx).toBe(false);
            return;
          }

          if (paymentMode === 'single') {
            expect(result.singleSplits).toBe(units);
            expect(result.voucherSplits).toBe(0);
            expect(result.cardSplits).toBe(0);
            expect(result.hasMultiSplitTx).toBe(units >= 2);
            return;
          }

          expect(result.singleSplits).toBe(0);
          expect(result.hasMultiSplitTx).toBe(
            result.voucherSplits >= 2 || result.cardSplits >= 2
          );

          const targetCents = Math.round(Math.max(0, calculatedSum) * 100);
          const unitCents = Math.round(Math.max(0, voucherUnitValue) * 100);
          const voucherCents = Math.max(0, voucherCount) * unitCents;

          if (targetCents >= units) {
            if (voucherCents >= targetCents) {
              expect(result.voucherSplits).toBe(units);
              expect(result.cardSplits).toBe(0);
            } else if (voucherCents === 0) {
              expect(result.voucherSplits).toBe(0);
              expect(result.cardSplits).toBe(units);
            } else {
              expect(result.voucherSplits).toBeGreaterThanOrEqual(1);
              expect(result.cardSplits).toBeGreaterThanOrEqual(1);
              const totalEmitted = result.voucherSplits + result.cardSplits;
              expect(totalEmitted).toBeGreaterThanOrEqual(units);
              expect(totalEmitted).toBeLessThanOrEqual(units + 1);
            }
          }

          if (result.hasMultiSplitTx) {
            expect(describeGroupTitleTargets(result).length).toBeGreaterThan(0);
          }
        }
      )
    );
  });

  test('buildDefaultGroupTitle trims inputs and handles blank store/date cleanly', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 30 }),
        fc.string({ maxLength: 20 }),
        (storeName, purchaseDate) => {
          const title = buildDefaultGroupTitle(storeName, purchaseDate);
          const cleanStore = storeName.trim();
          const cleanDate = purchaseDate.trim();
          if (!cleanStore) {
            expect(title).toBe('');
            return;
          }
          expect(title.startsWith(cleanStore)).toBe(true);
          if (cleanDate) {
            expect(title).toBe(`${cleanStore} - ${cleanDate}`);
          } else {
            expect(title).toBe(cleanStore);
          }
        }
      )
    );
  });
});

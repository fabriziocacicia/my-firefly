import { describe, expect, it } from 'bun:test';
import { DraftReceiptItem } from '../../types';
import {
  buildDefaultGroupTitle,
  computeSplitPreview,
  describeGroupTitleTargets,
} from './splitPreviewUtils';

const makeItem = (
  overrides: Partial<DraftReceiptItem> & { product_id: number; line_total: number }
): DraftReceiptItem => ({
  temp_id: `tmp-${overrides.product_id}`,
  product_name: `Product ${overrides.product_id}`,
  sale_mode: 'packaged',
  quantity: 1,
  unit: 'pcs',
  package_size: 1,
  paid_price: overrides.line_total,
  is_discount: false,
  ...overrides,
});

describe('splitPreviewUtils', () => {
  it('counts single-split vs multi-split packaged and loose_weight items accurately', () => {
    // 1 packaged item qty=1 -> 1 split (hidden)
    const singleOne = computeSplitPreview({
      items: [makeItem({ product_id: 1, quantity: 1, line_total: 2.0 })],
      calculatedSum: 2.0,
      paymentMode: 'single',
      voucherCount: 0,
      voucherUnitValue: 5.16,
    });
    expect(singleOne.singleSplits).toBe(1);
    expect(singleOne.hasMultiSplitTx).toBe(false);

    // 1 packaged item qty=2 -> expands into 2 splits (visible!)
    const singlePackQty2 = computeSplitPreview({
      items: [makeItem({ product_id: 1, quantity: 2, paid_price: 1.5, line_total: 3.0 })],
      calculatedSum: 3.0,
      paymentMode: 'single',
      voucherCount: 0,
      voucherUnitValue: 5.16,
    });
    expect(singlePackQty2.singleSplits).toBe(2);
    expect(singlePackQty2.hasMultiSplitTx).toBe(true);

    // 1 loose_weight item qty=1.35 kg + 1 freebie (0.00) -> only 1 billable split
    const looseWithFreebie = computeSplitPreview({
      items: [
        makeItem({
          product_id: 1,
          sale_mode: 'loose_weight',
          quantity: 1.35,
          unit: 'kg',
          line_total: 4.5,
        }),
        makeItem({ product_id: 2, quantity: 1, line_total: 0 }),
      ],
      calculatedSum: 4.5,
      paymentMode: 'single',
      voucherCount: 0,
      voucherUnitValue: 5.16,
    });
    expect(looseWithFreebie.singleSplits).toBe(1);
    expect(looseWithFreebie.hasMultiSplitTx).toBe(false);
  });

  it('mirrors backend voucher boundary partitioning and detects >=2 splits on either half', () => {
    // 1 item €8.00 split with 1 voucher (€5.16) -> 1 voucher split + 1 card split (neither > 1)
    const oneSplitEach = computeSplitPreview({
      items: [makeItem({ product_id: 1, quantity: 1, line_total: 8.0 })],
      calculatedSum: 8.0,
      paymentMode: 'split_vouchers',
      voucherCount: 1,
      voucherUnitValue: 5.16,
    });
    expect(oneSplitEach.voucherSplits).toBe(1);
    expect(oneSplitEach.cardSplits).toBe(1);
    expect(oneSplitEach.hasMultiSplitTx).toBe(false);

    // 2 items (€6.00 + €9.00) with 2 vouchers (€10.32) -> Voucher: 2 splits, Card: 1 split
    const voucherMultiCardSingle = computeSplitPreview({
      items: [
        makeItem({ product_id: 1, quantity: 1, line_total: 6.0 }),
        makeItem({ product_id: 2, quantity: 1, line_total: 9.0 }),
      ],
      calculatedSum: 15.0,
      paymentMode: 'split_vouchers',
      voucherCount: 2,
      voucherUnitValue: 5.16,
    });
    expect(voucherMultiCardSingle.voucherSplits).toBe(2);
    expect(voucherMultiCardSingle.cardSplits).toBe(1);
    expect(voucherMultiCardSingle.hasMultiSplitTx).toBe(true);
    expect(describeGroupTitleTargets(voucherMultiCardSingle)).toContain('Voucher (2 splits)');
    expect(describeGroupTitleTargets(voucherMultiCardSingle)).toContain('Card (1 split keeps item name)');

    // €3.00 + 2x €4.00 (€11.00) with 1 voucher (€5.16) -> Voucher: 2 splits, Card: 2 splits
    const bothMulti = computeSplitPreview({
      items: [
        makeItem({ product_id: 1, quantity: 1, line_total: 3.0 }),
        makeItem({ product_id: 2, quantity: 2, paid_price: 4.0, line_total: 8.0 }),
      ],
      calculatedSum: 11.0,
      paymentMode: 'split_vouchers',
      voucherCount: 1,
      voucherUnitValue: 5.16,
    });
    expect(bothMulti.voucherSplits).toBe(2);
    expect(bothMulti.cardSplits).toBe(2);
    expect(bothMulti.hasMultiSplitTx).toBe(true);
    expect(describeGroupTitleTargets(bothMulti)).toContain('Voucher (2 splits) & Card (2 splits)');

    // Exact boundary (€5.16 + €4.00 + €3.00 = €12.16, 1 voucher €5.16) -> Voucher: 1 split, Card: 2 splits
    const voucherSingleCardMulti = computeSplitPreview({
      items: [
        makeItem({ product_id: 1, quantity: 1, line_total: 5.16 }),
        makeItem({ product_id: 2, quantity: 1, line_total: 4.0 }),
        makeItem({ product_id: 3, quantity: 1, line_total: 3.0 }),
      ],
      calculatedSum: 12.16,
      paymentMode: 'split_vouchers',
      voucherCount: 1,
      voucherUnitValue: 5.16,
    });
    expect(voucherSingleCardMulti.voucherSplits).toBe(1);
    expect(voucherSingleCardMulti.cardSplits).toBe(2);
    expect(voucherSingleCardMulti.hasMultiSplitTx).toBe(true);
    expect(describeGroupTitleTargets(voucherSingleCardMulti)).toContain('Card (2 splits)');
    expect(describeGroupTitleTargets(voucherSingleCardMulti)).toContain('Voucher (1 split keeps item name)');

    // 100% covered by vouchers -> Card has 0 splits
    const fullVoucherMulti = computeSplitPreview({
      items: [
        makeItem({ product_id: 1, quantity: 1, line_total: 5.16 }),
        makeItem({ product_id: 2, quantity: 1, line_total: 5.16 }),
      ],
      calculatedSum: 10.32,
      paymentMode: 'split_vouchers',
      voucherCount: 2,
      voucherUnitValue: 5.16,
    });
    expect(fullVoucherMulti.voucherSplits).toBe(2);
    expect(fullVoucherMulti.cardSplits).toBe(0);
    expect(fullVoucherMulti.hasMultiSplitTx).toBe(true);
    expect(describeGroupTitleTargets(fullVoucherMulti)).toBe(
      'Applies to Voucher transaction (2 splits)'
    );
  });

  it('builds default group title cleanly from store name and purchase date', () => {
    expect(buildDefaultGroupTitle('Conad Via Roma', '2026-11-29')).toBe(
      'Conad Via Roma - 2026-11-29'
    );
    expect(buildDefaultGroupTitle('  Conad  ', '2026-11-29')).toBe('Conad - 2026-11-29');
    expect(buildDefaultGroupTitle('', '2026-11-29')).toBe('');
  });
});

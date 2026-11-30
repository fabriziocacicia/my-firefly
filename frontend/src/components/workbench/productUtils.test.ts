import { describe, expect, it } from 'bun:test';
import { DraftReceiptItem, Tag, TagImplication } from '../../types';
import {
  applyDraftItemUpdate,
  computeDiscountFlag,
  computePriceFromInput,
  formatPassiveUnitRate,
  getEditablePaidPrice,
  getEffectivePriceInputMode,
  getEffectiveTagsForIds,
  getImpliedParentSources,
  normalizeDraftItem,
  pruneRedundantAncestorTagIds,
  toReceiptItemPayload,
} from './productUtils';

const tags: Tag[] = [
  { id: 1, name: 'Mele', group: 'Food', color: '#000000' },
  { id: 2, name: 'Frutta', group: 'Food', color: '#000000' },
  { id: 3, name: 'Alimentari', group: 'Food', color: '#000000' },
  { id: 4, name: 'Bio', group: 'Attribute', color: '#000000' },
  { id: 5, name: 'Pere', group: 'Food', color: '#000000' },
];

const implications: TagImplication[] = [
  { child_tag_id: 1, parent_tag_id: 2 }, // Mele -> Frutta
  { child_tag_id: 5, parent_tag_id: 2 }, // Pere -> Frutta
  { child_tag_id: 2, parent_tag_id: 3 }, // Frutta -> Alimentari
];

describe('productUtils tag enforcement helpers', () => {
  it('prunes redundant direct ancestors while preserving order and orthogonal tags', () => {
    expect(pruneRedundantAncestorTagIds([2, 1, 3, 4, 1], implications)).toEqual([1, 4]);
    expect(pruneRedundantAncestorTagIds([2, 4, 3], implications)).toEqual([2, 4]);
    expect(pruneRedundantAncestorTagIds([3, 4], implications)).toEqual([3, 4]);
  });

  it('tracks which direct child tags require each implied ancestor', () => {
    const sources = getImpliedParentSources([1, 5, 4], tags, implications);
    expect(sources.get(2)?.map(t => t.name)).toEqual(['Mele', 'Pere']);
    expect(sources.get(3)?.map(t => t.name)).toEqual(['Mele', 'Pere']);
    expect(sources.has(1)).toBe(false);
    expect(sources.has(4)).toBe(false);
  });

  it('computes effective direct and implied tags cleanly after pruning', () => {
    const pruned = pruneRedundantAncestorTagIds([2, 1, 4], implications);
    const eff = getEffectiveTagsForIds(pruned, tags, implications);
    expect(eff.direct.map(t => t.name)).toEqual(['Mele', 'Bio']);
    expect(eff.implied.map(t => t.name)).toEqual(['Alimentari', 'Frutta']);
  });
});

describe('loose_weight workbench pricing helpers', () => {
  const makeLooseDraft = (overrides: Partial<DraftReceiptItem> = {}): DraftReceiptItem => ({
    temp_id: 'tmp-1',
    product_id: 10,
    product_name: 'Banane Bio',
    sale_mode: 'loose_weight',
    quantity: 0.928,
    unit: 'kg',
    package_size: 1,
    paid_price: 2.7586,
    total_price: 2.56,
    regular_price: undefined,
    is_discount: false,
    line_total: 2.56,
    ...overrides,
  });

  it('forces total price mode for loose_weight and preserves chosen mode for packaged', () => {
    expect(getEffectivePriceInputMode('loose_weight', 'unit')).toBe('total');
    expect(getEffectivePriceInputMode('loose_weight', 'total')).toBe('total');
    expect(getEffectivePriceInputMode('packaged', 'unit')).toBe('unit');
    expect(getEffectivePriceInputMode('packaged', 'total')).toBe('total');
    expect(getEffectivePriceInputMode(undefined, 'unit')).toBe('unit');
  });

  it('returns line total paid for loose_weight and unit price for packaged in getEditablePaidPrice', () => {
    const loose = makeLooseDraft();
    expect(getEditablePaidPrice(loose)).toBe(2.56);

    const legacyLoose = makeLooseDraft({ total_price: undefined, paid_price: 2.7586, line_total: 2.56 });
    expect(getEditablePaidPrice(legacyLoose)).toBe(2.56);

    const packaged = makeLooseDraft({
      sale_mode: 'packaged',
      quantity: 2,
      unit: 'pcs',
      paid_price: 1.5,
      total_price: undefined,
      line_total: 3.0,
    });
    expect(getEditablePaidPrice(packaged)).toBe(1.5);
  });

  it('preserves total_price and line_total when weight changes on a loose_weight draft item', () => {
    const initial = makeLooseDraft({ quantity: 0.928, total_price: 2.56, line_total: 2.56 });
    const afterWeightEdit = applyDraftItemUpdate(initial, { quantity: 1.0 });

    expect(afterWeightEdit.quantity).toBe(1.0);
    expect(afterWeightEdit.total_price).toBe(2.56);
    expect(afterWeightEdit.line_total).toBe(2.56);
    expect(afterWeightEdit.paid_price).toBe(2.56);

    const afterPriceEdit = applyDraftItemUpdate(afterWeightEdit, { total_price: 2.9 });
    expect(afterPriceEdit.quantity).toBe(1.0);
    expect(afterPriceEdit.total_price).toBe(2.9);
    expect(afterPriceEdit.line_total).toBe(2.9);
  });

  it('clears total_price when quantity changes on a packaged draft item', () => {
    const packaged = makeLooseDraft({
      sale_mode: 'packaged',
      quantity: 2,
      unit: 'pcs',
      paid_price: 1.5,
      total_price: 3.0,
      line_total: 3.0,
    });
    const updated = applyDraftItemUpdate(packaged, { quantity: 3 });

    expect(updated.total_price).toBeUndefined();
    expect(updated.line_total).toBe(4.5);
  });

  it('hydrates legacy loose_weight drafts without total_price or with null/non-finite total_price safely', () => {
    const legacy = makeLooseDraft({ total_price: undefined, line_total: 2.56, paid_price: 2.7586 });
    const normalized = normalizeDraftItem(legacy);

    expect(normalized.total_price).toBe(2.56);
    expect(normalized.line_total).toBe(2.56);

    const nullTotal = makeLooseDraft({
      total_price: null as unknown as number,
      line_total: 2.56,
    });
    expect(getEditablePaidPrice(nullTotal)).toBe(2.56);
    expect(normalizeDraftItem(nullTotal).total_price).toBe(2.56);

    const nanTotal = makeLooseDraft({
      total_price: Number.NaN,
      line_total: 2.56,
    });
    expect(getEditablePaidPrice(nanTotal)).toBe(2.56);
  });

  it('re-evaluates is_discount when inline edits change price or regular_price', () => {
    const initial = makeLooseDraft({ total_price: 2.56, line_total: 2.56, is_discount: false });

    const withRegular = applyDraftItemUpdate(initial, { regular_price: 3.2 });
    expect(withRegular.is_discount).toBe(true);

    const raisedAboveRegular = applyDraftItemUpdate(withRegular, { total_price: 3.5 });
    expect(raisedAboveRegular.is_discount).toBe(false);

    const discountedAgain = applyDraftItemUpdate(raisedAboveRegular, { total_price: 2.56 });
    expect(discountedAgain.is_discount).toBe(true);

    const clearedRegular = applyDraftItemUpdate(discountedAgain, { regular_price: undefined });
    expect(clearedRegular.is_discount).toBe(false);
  });

  it('computes line total and derived paidPrice from computePriceFromInput in total mode', () => {
    expect(computePriceFromInput('total', '2.56', 0.928)).toEqual({
      paidPrice: 2.7586,
      totalPrice: 2.56,
      lineTotal: 2.56,
    });
    expect(computePriceFromInput('total', '-1', 0.928)).toBeNull();
  });

  it('formats passive unit rate cleanly across kg, g, l, ml, pcs and ignores invalid numbers', () => {
    expect(formatPassiveUnitRate(2.56, 0.928, 'kg')).toBe('€2.76/kg');
    expect(formatPassiveUnitRate(2.5, 500, 'g')).toBe('€5.00/kg');
    expect(formatPassiveUnitRate(3.0, 2, 'l')).toBe('€1.50/L');
    expect(formatPassiveUnitRate(1.5, 750, 'ml')).toBe('€2.00/L');
    expect(formatPassiveUnitRate(1.0, 2, 'pcs')).toBe('€0.50/pc');
    expect(formatPassiveUnitRate(0, 1, 'kg')).toBeNull();
    expect(formatPassiveUnitRate(2.56, 0, 'kg')).toBeNull();
  });

  it('evaluates discount flag at line level for loose_weight and unit level for packaged', () => {
    // 0.928 kg paid €2.56 vs regular €2.70 (note 2.70 < 2.7586 €/kg, yet still discounted!)
    expect(
      computeDiscountFlag({
        saleMode: 'loose_weight',
        paidUnitPrice: 2.7586,
        lineTotal: 2.56,
        regularPrice: 2.7,
        explicitDiscount: false,
      })
    ).toBe(true);

    expect(
      computeDiscountFlag({
        saleMode: 'loose_weight',
        paidUnitPrice: 2.7586,
        lineTotal: 2.56,
        regularPrice: 2.56,
        explicitDiscount: false,
      })
    ).toBe(false);

    expect(
      computeDiscountFlag({
        saleMode: 'packaged',
        paidUnitPrice: 1.5,
        lineTotal: 3.0,
        regularPrice: 2.0,
        explicitDiscount: false,
      })
    ).toBe(true);
  });

  it('maps loose_weight draft items to total_price + regular_total_price API payloads', () => {
    const loose = makeLooseDraft({
      quantity: 0.928,
      total_price: 2.56,
      line_total: 2.56,
      regular_price: 2.7,
      is_discount: true,
    });
    expect(toReceiptItemPayload(loose)).toEqual({
      product_id: 10,
      quantity: 0.928,
      unit: 'kg',
      package_size: 1,
      paid_price: undefined,
      total_price: 2.56,
      regular_price: undefined,
      regular_total_price: 2.7,
      is_discount: true,
    });

    const packaged = makeLooseDraft({
      sale_mode: 'packaged',
      quantity: 2,
      unit: 'pcs',
      paid_price: 1.5,
      total_price: undefined,
      line_total: 3.0,
      regular_price: 2.0,
      is_discount: true,
    });
    expect(toReceiptItemPayload(packaged)).toEqual({
      product_id: 10,
      quantity: 2,
      unit: 'pcs',
      package_size: 1,
      paid_price: 1.5,
      total_price: undefined,
      regular_price: 2.0,
      is_discount: true,
    });
  });
});

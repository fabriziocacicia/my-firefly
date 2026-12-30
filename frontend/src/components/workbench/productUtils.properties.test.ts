import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type {
  DraftReceiptItem,
  MeasureUnit,
  SaleMode,
  Tag,
  TagImplication,
} from '../../types';
import {
  applyDraftItemUpdate,
  computeDiscountFlag,
  computePriceFromInput,
  expandTagIdsLocal,
  formatPassiveUnitRate,
  getEditablePaidPrice,
  getEffectiveTagsForIds,
  getImpliedParentSources,
  normalizeDraftItem,
  pruneRedundantAncestorTagIds,
  round2,
  round4,
  toReceiptItemPayload,
} from './productUtils';

const NODE_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const MEASURE_UNITS: MeasureUnit[] = ['g', 'kg', 'ml', 'l', 'pcs'];

const anyGraphArb: fc.Arbitrary<TagImplication[]> = fc.array(
  fc.record({
    child_tag_id: fc.constantFrom(...NODE_IDS),
    parent_tag_id: fc.constantFrom(...NODE_IDS),
  }),
  { maxLength: 25 }
);

const dagArb: fc.Arbitrary<TagImplication[]> = fc
  .shuffledSubarray(NODE_IDS, { minLength: NODE_IDS.length, maxLength: NODE_IDS.length })
  .chain((order) => {
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < order.length; i += 1) {
      for (let j = i + 1; j < order.length; j += 1) {
        pairs.push([order[i], order[j]]);
      }
    }
    return fc.array(fc.boolean(), { minLength: pairs.length, maxLength: pairs.length }).map((flags) =>
      pairs
        .filter((_, idx) => flags[idx])
        .map(([child_tag_id, parent_tag_id]) => ({ child_tag_id, parent_tag_id }))
    );
  });

const makeTags = (names: string[]): Tag[] =>
  NODE_IDS.map((id, idx) => ({
    id,
    name: names[idx] ?? `Tag${id}`,
    group: 'General',
    color: '#3B82F6',
  }));

describe('productUtils tag DAG properties', () => {
  test('closure axioms and termination on arbitrary cyclic graphs', () => {
    fc.assert(
      fc.property(
        anyGraphArb,
        fc.array(fc.constantFrom(...NODE_IDS), { maxLength: 8 }),
        fc.array(fc.constantFrom(...NODE_IDS), { maxLength: 8 }),
        fc.array(fc.string({ minLength: 1, maxLength: 10 }), {
          minLength: NODE_IDS.length,
          maxLength: NODE_IDS.length,
        }),
        (imps, seedA, seedB, names) => {
          const allTags = makeTags(names);
          const expandedA = expandTagIdsLocal(seedA, imps);
          const expandedUnion = expandTagIdsLocal([...seedA, ...seedB], imps);

          // Extensivity
          for (const id of seedA) {
            expect(expandedA.has(id)).toBe(true);
          }
          // Monotonicity
          for (const id of expandedA) {
            expect(expandedUnion.has(id)).toBe(true);
          }
          // Idempotency
          expect(expandTagIdsLocal(Array.from(expandedA), imps)).toEqual(expandedA);

          // Termination of all other graph helpers on cycles
          pruneRedundantAncestorTagIds(seedA, imps);
          getImpliedParentSources(seedA, allTags, imps);
          getEffectiveTagsForIds(seedA, allTags, imps);
        }
      )
    );
  });

  test('pruning equivalence, idempotency, and minimality on DAGs', () => {
    fc.assert(
      fc.property(
        dagArb,
        fc.array(fc.constantFrom(...NODE_IDS), { maxLength: 12 }),
        (imps, rawIds) => {
          const pruned = pruneRedundantAncestorTagIds(rawIds, imps);
          const deduped = Array.from(new Set(rawIds));

          // Duplicate-free order-preserving subsequence
          expect(new Set(pruned).size).toBe(pruned.length);
          let cursor = 0;
          for (const id of pruned) {
            const found = deduped.indexOf(id, cursor);
            expect(found).toBeGreaterThanOrEqual(cursor);
            cursor = found + 1;
          }

          // Closure equivalence
          expect(expandTagIdsLocal(pruned, imps)).toEqual(expandTagIdsLocal(rawIds, imps));
          // Idempotent
          expect(pruneRedundantAncestorTagIds(pruned, imps)).toEqual(pruned);

          // No kept tag is a strict ancestor of another kept tag
          const kept = new Set(pruned);
          for (const id of pruned) {
            const parents = imps.filter((e) => e.child_tag_id === id).map((e) => e.parent_tag_id);
            const strictAncestors = expandTagIdsLocal(parents, imps);
            strictAncestors.delete(id);
            for (const anc of strictAncestors) {
              expect(kept.has(anc)).toBe(false);
            }
          }
        }
      )
    );
  });

  test('getEffectiveTagsForIds and getImpliedParentSources maintain disjointness and ordering', () => {
    fc.assert(
      fc.property(
        dagArb,
        fc.array(fc.constantFrom(...NODE_IDS), { maxLength: 8 }),
        fc.array(fc.string({ minLength: 1, maxLength: 10 }), {
          minLength: NODE_IDS.length,
          maxLength: NODE_IDS.length,
        }),
        (imps, rawDirectIds, names) => {
          const directIds = Array.from(new Set(rawDirectIds));
          const directSet = new Set(directIds);
          const allTags = makeTags(names);

          const { direct, implied } = getEffectiveTagsForIds(directIds, allTags, imps);
          const directOutIds = new Set(direct.map((t) => t.id));
          const impliedOutIds = new Set(implied.map((t) => t.id));

          // Disjoint
          for (const id of directOutIds) {
            expect(impliedOutIds.has(id)).toBe(false);
          }

          // Union equals transitive closure restricted to allTags
          const unionIds = new Set([...directOutIds, ...impliedOutIds]);
          expect(unionIds).toEqual(expandTagIdsLocal(directIds, imps));

          // Implied sorted via localeCompare
          const impliedNames = implied.map((t) => t.name);
          expect(impliedNames).toEqual([...impliedNames].sort((a, b) => a.localeCompare(b)));

          // Parent sources exclude direct tags and only cite direct tags
          const sources = getImpliedParentSources(directIds, allTags, imps);
          for (const [parentId, srcTags] of sources.entries()) {
            expect(directSet.has(parentId)).toBe(false);
            for (const tag of srcTags) {
              expect(directSet.has(tag.id)).toBe(true);
            }
          }
        }
      )
    );
  });
});

describe('productUtils draft pricing properties', () => {
  test('computePriceFromInput invariants for total and unit modes', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'unit' | 'total'>('unit', 'total'),
        fc.double({ min: 0, max: 500, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 50, noNaN: true, noDefaultInfinity: true }),
        (mode, price, qty) => {
          const raw = price.toFixed(2);
          const parsed = parseFloat(raw);
          const res = computePriceFromInput(mode, raw, qty);
          expect(res).not.toBeNull();
          expect(computePriceFromInput(mode, raw.replace('.', ','), qty)).toEqual(res);
          expect(computePriceFromInput(mode, '15,,5', qty)).toBeNull();
          if (!res) return;

          if (mode === 'total') {
            expect(res.totalPrice).toBe(round2(parsed));
            expect(res.lineTotal).toBe(round2(parsed));
            expect(res.paidPrice).toBe(round4(parsed / qty));
          } else {
            expect(res.totalPrice).toBeUndefined();
            expect(res.paidPrice).toBe(parsed);
            expect(res.lineTotal).toBe(round2(qty * parsed));
          }

          expect(computePriceFromInput(mode, '-1.00', qty)).toBeNull();
          expect(computePriceFromInput(mode, raw, 0)).toBeNull();
          expect(computePriceFromInput(mode, 'abc', qty)).toBeNull();
        }
      )
    );
  });

  test('normalizeDraftItem is idempotent and toReceiptItemPayload handles loose_weight cleanly', () => {
    fc.assert(
      fc.property(
        fc.record({
          product_id: fc.integer({ min: 1, max: 500 }),
          sale_mode: fc.constantFrom<SaleMode>('packaged', 'loose_weight'),
          quantity: fc.double({ min: 0.05, max: 20, noNaN: true, noDefaultInfinity: true }),
          unit: fc.constantFrom(...MEASURE_UNITS),
          package_size: fc.double({ min: 0.1, max: 1000, noNaN: true, noDefaultInfinity: true }),
          paid_price: fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
          total_price: fc.option(
            fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
            { nil: undefined }
          ),
          line_total: fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
          regular_price: fc.option(
            fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
            { nil: undefined }
          ),
          is_discount: fc.boolean(),
        }),
        (r) => {
          const item: DraftReceiptItem = {
            temp_id: 'tmp-1',
            product_name: 'Item',
            ...r,
          };
          const norm1 = normalizeDraftItem(item);
          const norm2 = normalizeDraftItem(norm1);
          expect(norm2).toEqual(norm1);

          if (norm1.sale_mode === 'loose_weight') {
            expect(norm1.line_total).toBe(norm1.total_price);
            if (norm1.quantity > 0 && norm1.total_price !== undefined) {
              expect(norm1.paid_price).toBe(round4(norm1.total_price / norm1.quantity));
            }
          }

          const payload = toReceiptItemPayload(norm1);
          if (norm1.sale_mode === 'loose_weight') {
            expect(payload.paid_price).toBeUndefined();
            expect(payload.regular_price).toBeUndefined();
            expect(payload.total_price).toBe(getEditablePaidPrice(norm1));
            expect(payload.regular_total_price).toBe(norm1.regular_price);
          }
        }
      )
    );
  });

  test('applyDraftItemUpdate preserves immutability, mode rules, and discount recalculation', () => {
    fc.assert(
      fc.property(
        fc.record({
          product_id: fc.integer({ min: 1, max: 500 }),
          sale_mode: fc.constantFrom<SaleMode>('packaged', 'loose_weight'),
          quantity: fc.double({ min: 0.1, max: 20, noNaN: true, noDefaultInfinity: true }),
          unit: fc.constantFrom(...MEASURE_UNITS),
          package_size: fc.double({ min: 0.1, max: 1000, noNaN: true, noDefaultInfinity: true }),
          paid_price: fc.double({ min: 0.01, max: 100, noNaN: true, noDefaultInfinity: true }),
          total_price: fc.option(
            fc.double({ min: 0.01, max: 200, noNaN: true, noDefaultInfinity: true }),
            { nil: undefined }
          ),
          line_total: fc.double({ min: 0.01, max: 200, noNaN: true, noDefaultInfinity: true }),
          regular_price: fc.option(
            fc.double({ min: 0.01, max: 200, noNaN: true, noDefaultInfinity: true }),
            { nil: undefined }
          ),
          is_discount: fc.boolean(),
        }),
        fc.double({ min: 0.1, max: 20, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.option(fc.boolean(), { nil: undefined }),
        (base, nextQty, nextPaid, explicitDiscount) => {
          const existing: DraftReceiptItem = {
            temp_id: 'tmp-1',
            product_name: 'Item',
            ...base,
          };
          const snapshot = { ...existing };
          const updates: Partial<Omit<DraftReceiptItem, 'temp_id' | 'line_total'>> = {
            quantity: nextQty,
            ...(existing.sale_mode === 'loose_weight'
              ? { total_price: nextPaid }
              : { paid_price: nextPaid }),
            ...(explicitDiscount !== undefined ? { is_discount: explicitDiscount } : {}),
          };

          const updated = applyDraftItemUpdate(existing, updates);
          // Never mutates existing item
          expect(existing).toEqual(snapshot);

          if (updated.sale_mode === 'loose_weight') {
            expect(updated.total_price).toBe(round2(nextPaid));
            expect(updated.line_total).toBe(round2(nextPaid));
            expect(updated.paid_price).toBe(round4(round2(nextPaid) / nextQty));
          } else {
            expect(updated.total_price).toBeUndefined();
            expect(updated.line_total).toBe(round2(nextQty * nextPaid));
          }

          if (explicitDiscount !== undefined) {
            expect(updated.is_discount).toBe(explicitDiscount);
          } else if (typeof updated.regular_price === 'number' && Number.isFinite(updated.regular_price)) {
            expect(updated.is_discount).toBe(
              computeDiscountFlag({
                saleMode: updated.sale_mode,
                paidUnitPrice: updated.paid_price,
                lineTotal: updated.line_total,
                regularPrice: updated.regular_price,
                explicitDiscount: false,
              })
            );
          }
        }
      )
    );
  });

  test('computeDiscountFlag and formatPassiveUnitRate edge-case invariants', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<SaleMode>('packaged', 'loose_weight'),
        fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -10, max: 200, noNaN: true, noDefaultInfinity: true }),
        fc.option(fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }), {
          nil: undefined,
        }),
        fc.boolean(),
        fc.constantFrom(...MEASURE_UNITS),
        fc.oneof(
          fc.double({ min: -5, max: 0, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 1e-3, max: 500, noNaN: true, noDefaultInfinity: true })
        ),
        (saleMode, paidUnitPrice, lineTotal, regularPrice, explicitDiscount, unit, qty) => {
          const flagged = computeDiscountFlag({
            saleMode,
            paidUnitPrice,
            lineTotal,
            regularPrice,
            explicitDiscount,
          });
          if (explicitDiscount) {
            expect(flagged).toBe(true);
          } else if (regularPrice === undefined) {
            expect(flagged).toBe(false);
          }

          const rate = formatPassiveUnitRate(lineTotal, qty, unit);
          if (lineTotal <= 0 || qty <= 0) {
            expect(rate).toBeNull();
          } else {
            expect(rate).not.toBeNull();
            expect(rate!.startsWith('€')).toBe(true);
            expect(rate!.includes('/')).toBe(true);
            expect(rate!.includes('NaN')).toBe(false);
            expect(rate!.includes('Infinity')).toBe(false);
          }
        }
      )
    );
  });
});

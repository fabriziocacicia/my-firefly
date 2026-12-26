import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { Product } from '../../types';
import { filterLinkModalProducts } from './backlogProductSearch';

const wordArb = fc.string({
  unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')),
  minLength: 1,
  maxLength: 8,
});

const productsArb: fc.Arbitrary<Product[]> = fc
  .array(
    fc.record({
      nameWords: fc.array(wordArb, { minLength: 1, maxLength: 3 }),
      brandWords: fc.option(fc.array(wordArb, { minLength: 1, maxLength: 2 }), {
        nil: undefined,
      }),
    }),
    { maxLength: 20 }
  )
  .map((specs) =>
    specs.map(
      (s, idx): Product => ({
        id: idx + 1,
        name: s.nameWords.join(' '),
        brand: s.brandWords
          ? { id: idx + 1, name: s.brandWords.join(' '), is_private_label: false }
          : undefined,
        sale_mode: 'packaged',
        pack_count: 1,
        unit_size: 1,
        default_unit: 'pcs',
        package_size: 1,
        tags: [],
      })
    )
  );

describe('backlogProductSearch properties', () => {
  test('filterLinkModalProducts returns an order-preserving subset and treats whitespace as identity', () => {
    fc.assert(
      fc.property(
        productsArb,
        fc.string({ maxLength: 25 }),
        fc.string({ unit: fc.constantFrom(' ', '\t', '\n'), maxLength: 6 }),
        (products, query, ws) => {
          expect(filterLinkModalProducts(products, ws)).toEqual(products);

          const filtered = filterLinkModalProducts(products, query);
          const allIds = products.map((p) => p.id);
          const filteredIds = filtered.map((p) => p.id);

          let cursor = 0;
          for (const id of filteredIds) {
            const found = allIds.indexOf(id, cursor);
            expect(found).toBeGreaterThanOrEqual(cursor);
            cursor = found + 1;
          }
        }
      )
    );
  });

  test('filterLinkModalProducts is case- and token-order-invariant and anti-monotone', () => {
    fc.assert(
      fc.property(productsArb, wordArb, wordArb, wordArb, (products, a, b, extra) => {
        const ab = filterLinkModalProducts(products, `${a} ${b}`);
        const ba = filterLinkModalProducts(
          products,
          `${b.toUpperCase()}   ${a.toLowerCase()}`
        );
        expect(ba).toEqual(ab);

        const narrower = filterLinkModalProducts(products, `${a} ${b} ${extra}`);
        const abIds = new Set(ab.map((p) => p.id));
        expect(narrower.length).toBeLessThanOrEqual(ab.length);
        for (const p of narrower) {
          expect(abIds.has(p.id)).toBe(true);
        }
      })
    );
  });
});

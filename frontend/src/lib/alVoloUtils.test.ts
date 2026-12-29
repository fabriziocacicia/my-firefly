import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import type { DealAnalysis, Product, ProductPriceSummary } from '../types';
import {
  filterAndRankAlVoloProducts,
  formatNormalizedUnitRate,
  isDealRating,
  normalizeSearchText,
} from './alVoloUtils';

function makeProduct(overrides: Partial<Product> & { id: number; name: string }): Product {
  return {
    sale_mode: 'packaged',
    pack_count: 1,
    unit_size: 1,
    default_unit: 'kg',
    package_size: 1,
    tags: [],
    ...overrides,
  };
}

function makeSummary(
  productId: number,
  overrides: Partial<ProductPriceSummary> = {}
): ProductPriceSummary {
  return {
    product_id: productId,
    record_count: 0,
    latest_recorded_date: null,
    latest_paid_price: null,
    latest_normalized_unit_price: null,
    normalized_unit_label: '€/kg',
    analysis: null,
    ...overrides,
  };
}

describe('alVoloUtils', () => {
  it('strips diacritics, lowercases, and trims search text', () => {
    expect(normalizeSearchText('  Caffè Macinato Bio  ')).toBe('caffe macinato bio');
    expect(normalizeSearchText('Lattè')).toBe('latte');
  });

  it('formats normalized unit rates accurately and rejects invalid values', () => {
    expect(formatNormalizedUnitRate(2.48, '€/kg')).toBe('€2.48/kg');
    expect(formatNormalizedUnitRate(1.5, '€/L')).toBe('€1.50/L');
    expect(formatNormalizedUnitRate(0.35, '€/pc')).toBe('€0.35/pc');
    expect(formatNormalizedUnitRate(null, '€/kg')).toBeNull();
    expect(formatNormalizedUnitRate(undefined, '€/kg')).toBeNull();
    expect(formatNormalizedUnitRate(Number.NaN, '€/kg')).toBeNull();
    expect(formatNormalizedUnitRate(-1, '€/kg')).toBeNull();
  });

  it('ranks priced products by recency when query is empty, then unpriced alphabetically', () => {
    const products = [
      makeProduct({ id: 1, name: 'Zucchini' }),
      makeProduct({ id: 2, name: 'Apples' }),
      makeProduct({ id: 3, name: 'Pasta' }),
      makeProduct({ id: 4, name: 'Milk' }),
    ];
    const summaries = new Map<number, ProductPriceSummary>([
      [3, makeSummary(3, { record_count: 2, latest_recorded_date: '2026-04-01' })],
      [4, makeSummary(4, { record_count: 1, latest_recorded_date: '2026-04-10' })],
    ]);

    const ranked = filterAndRankAlVoloProducts(products, summaries, '');
    expect(ranked.map((p) => p.id)).toEqual([4, 3, 2, 1]);
  });

  it('matches across brand, category, barcode, tags, aliases, and diacritics with prefix priority', () => {
    const products = [
      makeProduct({
        id: 1,
        name: 'Caffè Espresso',
        brand: { id: 1, name: 'Lavazza', is_private_label: false },
        tags: [{ id: 10, name: 'Colazione', group: 'g', color: '#000' }],
        aliases: [
          {
            id: 50,
            product_id: 1,
            raw_description: 'MISCELA ORO BAR',
            normalized_description: 'miscela oro bar',
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
      }),
      makeProduct({
        id: 2,
        name: 'Latte Macchiato al Caffe',
        barcode: '8001234567890',
        firefly_category_name: 'Beverages',
      }),
    ];
    const summaries = new Map<number, ProductPriceSummary>();

    expect(filterAndRankAlVoloProducts(products, summaries, 'caffe').map((p) => p.id)).toEqual([1, 2]);
    expect(filterAndRankAlVoloProducts(products, summaries, 'lavazza oro').map((p) => p.id)).toEqual([1]);
    expect(filterAndRankAlVoloProducts(products, summaries, 'colazione').map((p) => p.id)).toEqual([1]);
    expect(filterAndRankAlVoloProducts(products, summaries, '8001234567890').map((p) => p.id)).toEqual([2]);
    expect(filterAndRankAlVoloProducts(products, summaries, 'beverages').map((p) => p.id)).toEqual([2]);
  });

  it('filters dealsOnly to ALL_TIME_LOW, GREAT_DEAL, and GOOD_DEAL only', () => {
    const dealRatings: Array<[number, DealAnalysis['deal_rating'] | null]> = [
      [1, 'ALL_TIME_LOW'],
      [2, 'GREAT_DEAL'],
      [3, 'GOOD_DEAL'],
      [4, 'REGULAR'],
      [5, null],
    ];
    const products = dealRatings.map(([id]) => makeProduct({ id, name: `Item ${id}` }));
    const summaries = new Map<number, ProductPriceSummary>(
      dealRatings.map(([id, rating]) => [
        id,
        makeSummary(id, {
          record_count: rating ? 1 : 0,
          latest_recorded_date: rating ? '2026-04-01' : null,
          analysis: rating
            ? {
                current_price: 1,
                regular_price: 2,
                discount_pct: 50,
                all_time_low: 1,
                baseline_regular_price: 2,
                deal_rating: rating,
              }
            : null,
        }),
      ])
    );

    const deals = filterAndRankAlVoloProducts(products, summaries, '', true);
    expect(deals.map((p) => p.id)).toEqual([1, 2, 3]);
  });
});

describe('alVoloUtils properties', () => {
  const productArb = fc.record({
    id: fc.integer({ min: 1, max: 500 }),
    name: fc.string({ minLength: 1, maxLength: 20 }),
    brandName: fc.option(fc.string({ minLength: 1, maxLength: 12 }), { nil: undefined }),
    rating: fc.constantFrom<DealAnalysis['deal_rating'] | null>(
      'ALL_TIME_LOW',
      'GREAT_DEAL',
      'GOOD_DEAL',
      'REGULAR',
      null
    ),
    date: fc.constantFrom('2026-01-01', '2026-03-15', '2026-04-20', null),
  });

  const uniqueListArb = fc
    .array(productArb, { maxLength: 25 })
    .map((items) => {
      const seen = new Set<number>();
      return items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
    });

  it('adding an extra search token yields a subset, and dealsOnly keeps only deal ratings', () => {
    fc.assert(
      fc.property(
        uniqueListArb,
        fc.string({ maxLength: 6 }),
        fc.string({ maxLength: 6 }),
        fc.boolean(),
        (rawItems, baseToken, extraToken, dealsOnly) => {
          const products = rawItems.map((item) =>
            makeProduct({
              id: item.id,
              name: item.name,
              brand: item.brandName
                ? { id: item.id, name: item.brandName, is_private_label: false }
                : undefined,
            })
          );
          const summaries = new Map<number, ProductPriceSummary>(
            rawItems.map((item) => [
              item.id,
              makeSummary(item.id, {
                record_count: item.date ? 1 : 0,
                latest_recorded_date: item.date,
                analysis: item.rating
                  ? {
                      current_price: 1,
                      regular_price: 2,
                      discount_pct: 50,
                      all_time_low: 1,
                      baseline_regular_price: 2,
                      deal_rating: item.rating,
                    }
                  : null,
              }),
            ])
          );

          const baseRes = filterAndRankAlVoloProducts(products, summaries, baseToken, dealsOnly);
          const narrowerRes = filterAndRankAlVoloProducts(
            products,
            summaries,
            `${baseToken} ${extraToken}`,
            dealsOnly
          );

          const baseIds = new Set(baseRes.map((p) => p.id));
          for (const p of narrowerRes) {
            expect(baseIds.has(p.id)).toBe(true);
          }

          if (dealsOnly) {
            for (const p of baseRes) {
              expect(isDealRating(summaries.get(p.id)?.analysis?.deal_rating)).toBe(true);
            }
          }

          // Case-insensitivity
          const upperRes = filterAndRankAlVoloProducts(
            products,
            summaries,
            baseToken.toUpperCase(),
            dealsOnly
          );
          expect(upperRes.map((p) => p.id)).toEqual(baseRes.map((p) => p.id));

          // Reversed input order yields identical output order
          const revRes = filterAndRankAlVoloProducts(
            [...products].reverse(),
            summaries,
            baseToken,
            dealsOnly
          );
          expect(revRes.map((p) => p.id)).toEqual(baseRes.map((p) => p.id));
        }
      ),
      { numRuns: 100 }
    );
  });
});

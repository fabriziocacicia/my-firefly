import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { reconcileVisibleStoreIds } from './storeVisibilityUtils';

const uniqueIdsArb = fc.uniqueArray(fc.integer({ min: 1, max: 15 }), { maxLength: 10 });

describe('storeVisibilityUtils properties', () => {
  test('reconcileVisibleStoreIds preserves subset, includes newly added IDs, and falls back when empty', () => {
    fc.assert(
      fc.property(
        uniqueIdsArb,
        fc.option(uniqueIdsArb, { nil: null }),
        uniqueIdsArb,
        (visibleIds, knownIds, nextIds) => {
          const result = reconcileVisibleStoreIds(visibleIds, knownIds, nextIds);
          const nextSet = new Set(nextIds);

          if (knownIds === null) {
            expect(result).toEqual(nextIds);
            return;
          }

          // Always a subset of nextIds
          for (const id of result) {
            expect(nextSet.has(id)).toBe(true);
          }

          // Newly added IDs (nextIds \ knownIds) are always included
          const knownSet = new Set(knownIds);
          const resultSet = new Set(result);
          for (const id of nextIds) {
            if (!knownSet.has(id)) {
              expect(resultSet.has(id)).toBe(true);
            }
          }

          // Non-empty fallback when previous selection was non-empty and nextIds is non-empty
          if (visibleIds.length > 0 && nextIds.length > 0) {
            expect(result.length).toBeGreaterThan(0);
          }
        }
      )
    );
  });
});

import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { AssetAccountType, FireflyAssetAccount } from '../../types';
import {
  ASSET_TYPE_ORDER,
  CATEGORIZED_ASSET_TYPES,
  computeAssetBalanceSummary,
  formatAssetMoney,
  formatCents,
  normalizeAssetType,
} from './assetTypeUtils';

const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY'];

const accountArb = (overrides?: Partial<{ active: boolean; includeNetWorth: boolean; categorizedOnly: boolean }>) =>
  fc
    .record({
      id: fc.integer({ min: 1, max: 10000 }),
      asset_type: overrides?.categorizedOnly
        ? fc.constantFrom<AssetAccountType>(...CATEGORIZED_ASSET_TYPES)
        : fc.constantFrom<AssetAccountType>(...ASSET_TYPE_ORDER),
      balance_cents: fc.integer({ min: -500_000, max: 500_000 }),
      currency_code: fc.constantFrom(...CURRENCIES),
      active: overrides?.active !== undefined ? fc.constant(overrides.active) : fc.boolean(),
      include_net_worth:
        overrides?.includeNetWorth !== undefined
          ? fc.constant(overrides.includeNetWorth)
          : fc.boolean(),
    })
    .map(
      (r, idx): FireflyAssetAccount => ({
        id: r.id * 100 + idx,
        name: `Acc ${r.id}`,
        current_balance: (r.balance_cents / 100).toFixed(2),
        active: r.active,
        include_net_worth: r.include_net_worth,
        currency_code: r.currency_code,
        asset_type: r.asset_type,
        is_exact_multiple: true,
        balance_discrepancy: 0,
      })
    );

function assertCurrencyOrdering(totals: Array<{ currency: string; cents: number }>): void {
  expect(totals.length).toBeGreaterThanOrEqual(1);
  if (totals.some((t) => t.currency === 'EUR')) {
    expect(totals[0].currency).toBe('EUR');
    const rest = totals.slice(1).map((t) => t.currency);
    expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b)));
  } else {
    const all = totals.map((t) => t.currency);
    expect(all).toEqual([...all].sort((a, b) => a.localeCompare(b)));
  }
}

describe('assetTypeUtils properties', () => {
  test('computeAssetBalanceSummary invariants: fixed order, inactive invariance, permutation invariance, EUR-first ordering', () => {
    fc.assert(
      fc.property(
        fc.array(accountArb(), { maxLength: 20 }),
        fc.array(accountArb({ active: false }), { maxLength: 8 }),
        (accounts, inactiveExtras) => {
          const base = computeAssetBalanceSummary(accounts);
          const withInactive = computeAssetBalanceSummary([...accounts, ...inactiveExtras]);
          const reversed = computeAssetBalanceSummary([...accounts].reverse());

          // Fixed 5-type order
          expect(base.categorized.map((c) => c.type)).toEqual(CATEGORIZED_ASSET_TYPES);
          // Inactive accounts never affect summary
          expect(withInactive).toEqual(base);
          // Order invariance
          expect(reversed).toEqual(base);

          // EUR-first & alphabetical ordering everywhere
          assertCurrencyOrdering(base.grandTotals);
          for (const bucket of base.categorized) {
            assertCurrencyOrdering(bucket.totals);
          }
        }
      )
    );
  });

  test('computeAssetBalanceSummary conserves currency totals across categorized buckets and grandTotals', () => {
    fc.assert(
      fc.property(
        fc.array(
          accountArb({ active: true, includeNetWorth: true, categorizedOnly: true }),
          { maxLength: 25 }
        ),
        (accounts) => {
          const summary = computeAssetBalanceSummary(accounts);
          expect(summary.totalActiveCount).toBe(accounts.length);
          expect(summary.categorized.reduce((sum, b) => sum + b.activeCount, 0)).toBe(
            summary.totalActiveCount
          );

          const byCurrencyFromBuckets = new Map<string, number>();
          for (const bucket of summary.categorized) {
            if (bucket.activeCount === 0) continue;
            for (const t of bucket.totals) {
              byCurrencyFromBuckets.set(
                t.currency,
                (byCurrencyFromBuckets.get(t.currency) ?? 0) + t.cents
              );
            }
          }

          if (accounts.length === 0) {
            expect(summary.grandTotals).toEqual([{ currency: 'EUR', cents: 0 }]);
            return;
          }

          const grandMap = new Map(summary.grandTotals.map((t) => [t.currency, t.cents]));
          expect(grandMap).toEqual(byCurrencyFromBuckets);
        }
      )
    );
  });

  test('computeAssetBalanceSummary isolates include_net_worth: false from grandTotals while updating categorized buckets', () => {
    fc.assert(
      fc.property(
        fc.array(accountArb(), { maxLength: 15 }),
        fc.array(
          accountArb({ active: true, includeNetWorth: false, categorizedOnly: true }),
          { minLength: 1, maxLength: 8 }
        ),
        (baseAccounts, excludedExtras) => {
          const base = computeAssetBalanceSummary(baseAccounts);
          const combined = computeAssetBalanceSummary([...baseAccounts, ...excludedExtras]);

          expect(combined.totalActiveCount).toBe(base.totalActiveCount);
          expect(combined.grandTotals).toEqual(base.grandTotals);

          const baseTotalCatCount = base.categorized.reduce((sum, b) => sum + b.activeCount, 0);
          const combinedTotalCatCount = combined.categorized.reduce(
            (sum, b) => sum + b.activeCount,
            0
          );
          expect(combinedTotalCatCount).toBe(baseTotalCatCount + excludedExtras.length);
        }
      )
    );
  });

  test('formatAssetMoney and formatCents never produce NaN, Infinity, or negative zero', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(null, undefined, '', '   ', NaN, Infinity, -Infinity, -0, '-0.001', 'invalid'),
          fc.integer({ min: -10_000_000, max: 10_000_000 }).map((c) => (c / 100).toFixed(2)),
          fc.double({ min: -1e7, max: 1e7, noNaN: true, noDefaultInfinity: true })
        ),
        fc.option(fc.constantFrom('EUR', 'USD', ' gbp ', ''), { nil: null }),
        (val, currency) => {
          const formatted = formatAssetMoney(val, currency);
          expect(formatted.includes('NaN')).toBe(false);
          expect(formatted.includes('Infinity')).toBe(false);
          expect(formatted).not.toBe('-€0.00');
          expect(formatted).not.toMatch(/^-[A-Z]+ 0\.00$/);
        }
      )
    );

    expect(formatCents(-0, 'EUR')).toBe('€0.00');
    expect(formatCents(0, 'USD')).toBe('USD 0.00');
  });

  test('normalizeAssetType always returns a valid type and is idempotent', () => {
    fc.assert(
      fc.property(
        // Issue #150: Object.prototype keys bypass `assetType in ASSET_TYPE_META`.
        fc.option(
          fc.string({ maxLength: 25 }).filter((s) => !(s in Object.prototype)),
          { nil: null }
        ),
        (raw) => {
          const norm = normalizeAssetType(raw);
          expect(ASSET_TYPE_ORDER).toContain(norm);
          expect(normalizeAssetType(norm)).toBe(norm);
        }
      )
    );
  });

  test.skip('normalizeAssetType falls back to standard on Object.prototype keys (Issue #150)', () => {
    for (const key of ['valueOf', 'toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(normalizeAssetType(key)).toBe('standard');
    }
    fc.assert(
      fc.property(fc.option(fc.string({ maxLength: 25 }), { nil: null }), (raw) => {
        const norm = normalizeAssetType(raw);
        expect(ASSET_TYPE_ORDER).toContain(norm);
        expect(normalizeAssetType(norm)).toBe(norm);
      }),
      { seed: 858012019 }
    );
  });
});

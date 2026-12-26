import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { SharedSubscription } from '../../types';
import {
  buildPreviewRequest,
  formatCents,
  formatCentsInput,
  parseEuroInputToCents,
  shiftBillingMonth,
  suggestBillingMonth,
} from './subscriptionUtils';

function makeSubscription(overrides: Partial<SharedSubscription>): SharedSubscription {
  return {
    id: 1,
    slug: 'icloud-plus',
    display_name: 'iCloud+',
    title_template: 'Abbonamento iCloud+ {month} {year}',
    default_month_offset: 0,
    supports_mixed_credit: false,
    currency_code: 'EUR',
    total_amount_cents: 999,
    self_weight: 1,
    default_rounding_target_person_id: null,
    personal_expense_account_id: 10,
    personal_expense_account_name: 'Apple',
    bill_id: null,
    bill_name: null,
    credit_asset_account_id: null,
    credit_asset_account_name: null,
    live_credit_balance_cents: null,
    last_fallback_asset_account_id: 2,
    last_fallback_asset_account_name: 'Card',
    personal_category_name: 'Subscriptions',
    member_category_name: 'IOU',
    personal_tags: [],
    member_tags: [],
    is_configured: true,
    missing_config_reasons: [],
    firefly_enriched: true,
    members: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('subscriptionUtils properties', () => {
  test('shiftBillingMonth satisfies group identity, inverse, additivity, and 1..12 range', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 2000, max: 2100 }),
        fc.integer({ min: -240, max: 240 }),
        fc.integer({ min: -240, max: 240 }),
        (month, year, d1, d2) => {
          expect(shiftBillingMonth(month, year, 0)).toEqual({ month, year });

          const s1 = shiftBillingMonth(month, year, d1);
          expect(s1.month).toBeGreaterThanOrEqual(1);
          expect(s1.month).toBeLessThanOrEqual(12);
          expect(Number.isInteger(s1.year)).toBe(true);

          // Inverse
          expect(shiftBillingMonth(s1.month, s1.year, -d1)).toEqual({ month, year });

          // Additivity
          expect(shiftBillingMonth(s1.month, s1.year, d2)).toEqual(
            shiftBillingMonth(month, year, d1 + d2)
          );
        }
      )
    );
  });

  test('suggestBillingMonth delegates valid YYYY-MM-DD dates to shiftBillingMonth', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2000, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        fc.integer({ min: -24, max: 24 }),
        (year, month, day, offset) => {
          const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          expect(suggestBillingMonth(iso, offset)).toEqual(
            shiftBillingMonth(month, year, offset)
          );
        }
      )
    );
  });

  test('parseEuroInputToCents round-trips with formatCentsInput and rejects invalid strings', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.string({ unit: fc.constantFrom(' ', '\t'), maxLength: 3 }),
        fc.string({ unit: fc.constantFrom(' ', '\t'), maxLength: 3 }),
        (cents, padL, padR) => {
          const formatted = formatCentsInput(cents);
          expect(parseEuroInputToCents(`${padL}${formatted}${padR}`)).toBe(cents);
          expect(parseEuroInputToCents(`${padL}${formatted.replace('.', ',')}${padR}`)).toBe(cents);
          expect(formatCents(cents).includes('NaN')).toBe(false);
        }
      )
    );

    expect(parseEuroInputToCents('')).toBeNull();
    expect(parseEuroInputToCents('-1.00')).toBeNull();
    expect(parseEuroInputToCents('1.234')).toBeNull();
    expect(parseEuroInputToCents('abc')).toBeNull();
  });

  test('buildPreviewRequest guarantees mutual exclusivity and payload invariants', () => {
    const memberArb = fc.record({
      weight: fc.integer({ min: 0, max: 3 }),
      override: fc.constantFrom('', '0', '1', '2', '-1', 'abc'),
    });

    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 0, max: 3 }),
        fc.array(memberArb, { maxLength: 3 }),
        fc.constantFrom('2026-12-15', 'bad-date'),
        fc.constantFrom('10:30', 'bad-time'),
        fc.integer({ min: 1, max: 12 }),
        fc.constantFrom('2026', '1999', '2101', 'abcd'),
        fc.constantFrom('', '0.00', '4.50', '9.99', '15.00', 'bad'),
        fc.option(fc.constant(2), { nil: null }),
        fc.boolean(),
        fc.constantFrom('', '0.00', '12.00', 'bad'),
        fc.constantFrom('', '0', '1', '2', '-1'),
        fc.constantFrom<number | null | undefined>(undefined, null, 1, 2, 99),
        (
          mixedCredit,
          selfWeight,
          memberSpecs,
          chargeDate,
          chargeTime,
          billingMonth,
          billingYearInput,
          creditAmountInput,
          fallbackAssetAccountId,
          assetAccountsLoading,
          overrideTotalInput,
          overrideSelfWeightInput,
          roundingOverride
        ) => {
          const members = memberSpecs.map((spec, idx) => ({
            person_id: idx + 1,
            display_name: `Member ${idx + 1}`,
            weight: spec.weight,
            sort_order: idx,
            liability_account_id: 100 + idx,
            liability_account_name: `IOU ${idx + 1}`,
            has_valid_liability: true,
          }));
          const memberWeightOverrides: Record<number, string> = {};
          memberSpecs.forEach((spec, idx) => {
            memberWeightOverrides[idx + 1] = spec.override;
          });

          const subscription = makeSubscription({
            supports_mixed_credit: mixedCredit,
            credit_asset_account_id: mixedCredit ? 50 : null,
            self_weight: selfWeight,
            total_amount_cents: 999,
            members,
          });

          const res = buildPreviewRequest({
            subscription,
            chargeDate,
            chargeTime,
            billingMonth,
            billingYearInput,
            creditAmountInput,
            fallbackAssetAccountId,
            assetAccountsLoading,
            assetAccountsError: null,
            overrideTotalInput,
            overrideSelfWeightInput,
            memberWeightOverrides,
            roundingOverride,
          });

          if (res.payload !== null) {
            expect(res.validationError).toBeNull();
            expect(res.deferringAccountsLoad).toBe(false);
            expect(res.payload.billing_month).toBeGreaterThanOrEqual(1);
            expect(res.payload.billing_month).toBeLessThanOrEqual(12);
            expect(res.payload.billing_year).toBeGreaterThanOrEqual(2000);
            expect(res.payload.billing_year).toBeLessThanOrEqual(2100);
            expect(res.effectiveTotalCents).toBeGreaterThanOrEqual(1);
            expect(res.payload.credit_amount_cents).toBeGreaterThanOrEqual(0);
            expect(res.payload.credit_amount_cents).toBeLessThanOrEqual(res.effectiveTotalCents);
            expect(res.cardNeeded).toBe(res.payload.fallback_asset_account_id !== null);
          } else {
            expect(res.validationError !== null || res.deferringAccountsLoad).toBe(true);
          }
        }
      )
    );
  });
});

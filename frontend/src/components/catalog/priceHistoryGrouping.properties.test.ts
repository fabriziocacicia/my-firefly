import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import type { PriceRecord } from '../../types';
import {
  canSelectForMerge,
  computeSelectedMergeTotal,
  getRecordTripKey,
  groupPriceHistoryRecords,
  isRecordMergeable,
} from './priceHistoryGrouping';

const DATES = [
  '2026-11-15',
  '2026-11-28',
  '2026-12-01',
  '2026-12-10',
  '2026-12-20',
  '2026-12-25',
];
const TIMES: Array<string | null> = [null, '09:15:00', '12:30:00', '18:45:00'];

const priceRecordSpecArb = fc.record({
  recorded_date: fc.constantFrom(...DATES),
  recorded_time: fc.constantFrom(...TIMES),
  firefly_account_id: fc.integer({ min: 1, max: 4 }),
  paid_cents: fc.integer({ min: 1, max: 20_000 }),
  source_type: fc.constantFrom('firefly_sync', 'receipt', 'manual'),
  merge_group_id: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
});

const recordsListArb: fc.Arbitrary<PriceRecord[]> = fc
  .array(priceRecordSpecArb, { maxLength: 25 })
  .map((specs) =>
    specs.map(
      (s, idx): PriceRecord => ({
        id: idx + 1,
        product_id: 1,
        firefly_account_id: s.firefly_account_id,
        store_name: `Store ${s.firefly_account_id}`,
        recorded_date: s.recorded_date,
        recorded_time: s.recorded_time,
        regular_price: s.paid_cents / 100,
        paid_price: s.paid_cents / 100,
        is_discount: false,
        quantity: 1,
        unit: 'pcs',
        source_type: s.source_type,
        merge_group_id: s.merge_group_id,
      })
    )
  );

describe('priceHistoryGrouping properties', () => {
  test('groupPriceHistoryRecords conserves records, orders segments newest-first, sorts splits by paid_price, and is permutation-invariant', () => {
    fc.assert(
      fc.property(recordsListArb, (records) => {
        const segments = groupPriceHistoryRecords(records);
        const reversed = groupPriceHistoryRecords([...records].reverse());

        // Permutation invariance
        expect(reversed).toEqual(segments);

        // Partition conservation
        const flat = segments.flatMap((seg) => seg.records);
        expect(flat.length).toBe(records.length);
        expect(new Set(flat.map((r) => r.id))).toEqual(new Set(records.map((r) => r.id)));

        for (let i = 0; i < segments.length; i += 1) {
          const seg = segments[i];
          expect(seg.records.length).toBeGreaterThanOrEqual(1);
          expect(seg.isMultiEntryTrip).toBe(seg.records.length > 1);
          for (const rec of seg.records) {
            expect(getRecordTripKey(rec)).toBe(seg.tripKey);
          }

          // Within-trip ordering: (paid_price asc, id asc)
          for (let j = 1; j < seg.records.length; j += 1) {
            const prev = seg.records[j - 1];
            const curr = seg.records[j];
            if (prev.paid_price !== curr.paid_price) {
              expect(prev.paid_price).toBeLessThan(curr.paid_price);
            } else {
              expect(prev.id).toBeLessThan(curr.id);
            }
          }

          // Segment ordering: newest-first (date desc, time desc, account asc) & distinct tripKey
          if (i > 0) {
            const prevSeg = segments[i - 1];
            expect(seg.tripKey).not.toBe(prevSeg.tripKey);
            const dateCmp = prevSeg.recordedDate.localeCompare(seg.recordedDate);
            if (dateCmp !== 0) {
              expect(dateCmp).toBeGreaterThan(0);
            } else {
              const timeCmp = (prevSeg.recordedTime ?? '').localeCompare(
                seg.recordedTime ?? ''
              );
              if (timeCmp !== 0) {
                expect(timeCmp).toBeGreaterThan(0);
              } else {
                expect(prevSeg.records[0].firefly_account_id).toBeLessThan(
                  seg.records[0].firefly_account_id
                );
              }
            }
          }
        }
      })
    );
  });

  test('canSelectForMerge and computeSelectedMergeTotal maintain merge selection invariants', () => {
    fc.assert(
      fc.property(
        recordsListArb,
        priceRecordSpecArb,
        (records, candidateSpec) => {
          const candidate: PriceRecord = {
            id: 999,
            product_id: 1,
            firefly_account_id: candidateSpec.firefly_account_id,
            recorded_date: candidateSpec.recorded_date,
            recorded_time: candidateSpec.recorded_time,
            regular_price: candidateSpec.paid_cents / 100,
            paid_price: candidateSpec.paid_cents / 100,
            is_discount: false,
            quantity: 1,
            unit: 'pcs',
            source_type: candidateSpec.source_type,
            merge_group_id: candidateSpec.merge_group_id,
          };

          expect(canSelectForMerge(candidate, [])).toBe(isRecordMergeable(candidate));

          if (records.length > 0) {
            expect(canSelectForMerge(candidate, records)).toBe(
              isRecordMergeable(candidate) &&
                getRecordTripKey(candidate) === getRecordTripKey(records[0])
            );
          }

          const total = computeSelectedMergeTotal(records);
          const expectedCents = records.reduce(
            (sum, rec) => sum + Math.round(rec.paid_price * 100),
            0
          );
          expect(total).toBe(Math.round(expectedCents) / 100);
          expect(computeSelectedMergeTotal([...records].reverse())).toBe(total);
        }
      )
    );
  });
});

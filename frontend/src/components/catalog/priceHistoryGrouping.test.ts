import { describe, expect, it } from 'bun:test';
import { PriceRecord } from '../../types';
import {
  canSelectForMerge,
  computeSelectedMergeTotal,
  groupPriceHistoryRecords,
  isRecordMergeable,
} from './priceHistoryGrouping';

function makeRecord(overrides: Partial<PriceRecord> = {}): PriceRecord {
  return {
    id: 1,
    product_id: 10,
    firefly_account_id: 20,
    store_name: 'MD Siculiana',
    recorded_date: '2026-11-25',
    recorded_time: '18:34:00',
    regular_price: 0.89,
    paid_price: 0.89,
    is_discount: false,
    quantity: 1,
    unit: 'g',
    source_type: 'firefly_sync',
    verification_status: 'verified',
    merge_group_id: null,
    ...overrides,
  };
}

describe('priceHistoryGrouping', () => {
  const tripVoucher = makeRecord({ id: 1, paid_price: 0.71 });
  const tripFullA = makeRecord({ id: 2, paid_price: 0.89 });
  const tripFullB = makeRecord({ id: 3, paid_price: 0.89 });
  const tripRemainder = makeRecord({ id: 4, paid_price: 0.2 });
  const earlierTrip = makeRecord({
    id: 5,
    paid_price: 1.4,
    recorded_time: '10:00:00',
  });
  const olderDay = makeRecord({
    id: 6,
    paid_price: 1.8,
    recorded_date: '2026-11-18',
    recorded_time: '12:00:00',
  });

  const sample = [olderDay, earlierTrip, tripVoucher, tripFullA, tripFullB, tripRemainder];

  it('orders trips newest-first while sorting splits inside each trip by price ascending', () => {
    const segments = groupPriceHistoryRecords(sample);
    expect(segments.length).toBe(3);

    expect(segments[0].isMultiEntryTrip).toBe(true);
    expect(segments[0].recordedDate).toBe('2026-11-25');
    expect(segments[0].recordedTime).toBe('18:34:00');
    expect(segments[0].storeName).toBe('MD Siculiana');
    // Boundary splits (0.20, 0.71) float together at the top of the trip group
    expect(segments[0].records.map(r => r.paid_price)).toEqual([0.2, 0.71, 0.89, 0.89]);
    expect(segments[0].records.map(r => r.id)).toEqual([4, 1, 2, 3]);

    expect(segments[1].isMultiEntryTrip).toBe(false);
    expect(segments[1].records.map(r => r.id)).toEqual([5]);

    expect(segments[2].isMultiEntryTrip).toBe(false);
    expect(segments[2].records.map(r => r.id)).toEqual([6]);
  });

  it('enforces single-trip compatibility and source_type rules for merge selection', () => {
    const receiptRec = makeRecord({ id: 10, source_type: 'receipt' });
    const alreadyMerged = makeRecord({
      id: 11,
      source_type: 'merged_firefly_sync',
      merge_group_id: 99,
    });
    const diffStore = makeRecord({ id: 12, firefly_account_id: 21 });

    expect(isRecordMergeable(tripVoucher)).toBe(true);
    expect(isRecordMergeable(receiptRec)).toBe(false);
    expect(isRecordMergeable(alreadyMerged)).toBe(false);

    expect(canSelectForMerge(tripVoucher, [])).toBe(true);
    expect(canSelectForMerge(receiptRec, [])).toBe(false);

    expect(canSelectForMerge(tripRemainder, [tripVoucher])).toBe(true);
    expect(canSelectForMerge(earlierTrip, [tripVoucher])).toBe(false);
    expect(canSelectForMerge(olderDay, [tripVoucher])).toBe(false);
    expect(canSelectForMerge(diffStore, [tripVoucher])).toBe(false);
  });

  it('computes exact combined merge preview totals without float drift', () => {
    expect(computeSelectedMergeTotal([tripVoucher, tripRemainder])).toBe(0.91);
    const a = makeRecord({ id: 20, paid_price: 0.1 });
    const b = makeRecord({ id: 21, paid_price: 0.2 });
    expect(computeSelectedMergeTotal([a, b])).toBe(0.3);
  });
});

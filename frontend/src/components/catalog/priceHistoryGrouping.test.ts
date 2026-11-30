import { describe, expect, it } from 'bun:test';
import { PriceRecord } from '../../types';
import {
  canSelectForMerge,
  computeSelectedMergeTotal,
  getMultiEntryTripKeys,
  getRecordTripKey,
  groupPriceHistoryRecords,
  isRecordMergeable,
  sortPriceRecords,
} from './priceHistoryGrouping';

function makeRecord(overrides: Partial<PriceRecord> = {}): PriceRecord {
  return {
    id: 1,
    product_id: 10,
    firefly_account_id: 20,
    store_name: 'Conad',
    recorded_date: '2026-11-20',
    recorded_time: '18:34:00',
    regular_price: 1.5,
    paid_price: 1.5,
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
  const tripVoucher = makeRecord({ id: 1, paid_price: 0.9 });
  const tripFull = makeRecord({ id: 2, paid_price: 1.5 });
  const tripRemainder = makeRecord({ id: 3, paid_price: 0.6 });
  const earlierTrip = makeRecord({
    id: 4,
    paid_price: 1.4,
    recorded_time: '10:00:00',
  });
  const olderDay = makeRecord({
    id: 5,
    paid_price: 1.8,
    recorded_date: '2026-11-18',
    recorded_time: '12:00:00',
  });

  const sample = [olderDay, earlierTrip, tripVoucher, tripFull, tripRemainder];

  it('sorts records cleanly by newest, price_asc, and price_desc', () => {
    expect(sortPriceRecords(sample, 'newest').map(r => r.id)).toEqual([3, 2, 1, 4, 5]);
    expect(sortPriceRecords(sample, 'price_asc').map(r => r.id)).toEqual([3, 1, 4, 2, 5]);
    expect(sortPriceRecords(sample, 'price_desc').map(r => r.id)).toEqual([5, 2, 4, 1, 3]);
  });

  it('groups consecutive same-trip records only when >= 2 share date, time, and store in newest mode', () => {
    const segmentsNewest = groupPriceHistoryRecords(sample, 'newest');
    expect(segmentsNewest.length).toBe(3);

    expect(segmentsNewest[0].isMultiEntryTrip).toBe(true);
    expect(segmentsNewest[0].records.map(r => r.id)).toEqual([3, 2, 1]);
    expect(segmentsNewest[0].recordedDate).toBe('2026-11-20');
    expect(segmentsNewest[0].recordedTime).toBe('18:34:00');
    expect(segmentsNewest[0].storeName).toBe('Conad');

    expect(segmentsNewest[1].isMultiEntryTrip).toBe(false);
    expect(segmentsNewest[1].records.map(r => r.id)).toEqual([4]);

    expect(segmentsNewest[2].isMultiEntryTrip).toBe(false);
    expect(segmentsNewest[2].records.map(r => r.id)).toEqual([5]);

    const segmentsPriceAsc = groupPriceHistoryRecords(sample, 'price_asc');
    expect(segmentsPriceAsc.length).toBe(5);
    expect(segmentsPriceAsc.every(s => !s.isMultiEntryTrip)).toBe(true);
    expect(segmentsPriceAsc.map(s => s.records[0].id)).toEqual([3, 1, 4, 2, 5]);
  });

  it('detects multi-entry trip keys across all records regardless of sort mode', () => {
    const multiKeys = getMultiEntryTripKeys(sample);
    expect(multiKeys.has(getRecordTripKey(tripVoucher))).toBe(true);
    expect(multiKeys.has(getRecordTripKey(earlierTrip))).toBe(false);
    expect(multiKeys.has(getRecordTripKey(olderDay))).toBe(false);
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
    expect(computeSelectedMergeTotal([tripVoucher, tripRemainder])).toBe(1.5);
    const a = makeRecord({ id: 20, paid_price: 0.1 });
    const b = makeRecord({ id: 21, paid_price: 0.2 });
    expect(computeSelectedMergeTotal([a, b])).toBe(0.3);
  });
});

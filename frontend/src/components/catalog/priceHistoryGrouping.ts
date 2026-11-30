import { PriceRecord } from '../../types';

export type PriceHistorySortMode = 'newest' | 'price_asc' | 'price_desc';

export interface PriceHistorySegment {
  tripKey: string;
  isMultiEntryTrip: boolean;
  storeName: string;
  recordedDate: string;
  recordedTime: string | null;
  records: PriceRecord[];
}

export function getRecordTripKey(record: PriceRecord): string {
  return `${record.recorded_date}|${record.recorded_time ?? ''}|${record.firefly_account_id}`;
}

export function isRecordMergeable(record: PriceRecord): boolean {
  return record.source_type === 'firefly_sync' && record.merge_group_id == null;
}

export function canSelectForMerge(
  candidate: PriceRecord,
  selectedRecords: PriceRecord[]
): boolean {
  if (!isRecordMergeable(candidate)) return false;
  if (selectedRecords.length === 0) return true;
  return getRecordTripKey(candidate) === getRecordTripKey(selectedRecords[0]);
}

export function computeSelectedMergeTotal(selectedRecords: PriceRecord[]): number {
  const totalCents = selectedRecords.reduce(
    (sum, rec) => sum + Math.round(rec.paid_price * 100),
    0
  );
  return Math.round(totalCents) / 100;
}

export function sortPriceRecords(
  records: PriceRecord[],
  sortMode: PriceHistorySortMode
): PriceRecord[] {
  const copy = [...records];
  copy.sort((a, b) => {
    if (sortMode === 'price_asc') {
      if (a.paid_price !== b.paid_price) return a.paid_price - b.paid_price;
    } else if (sortMode === 'price_desc') {
      if (a.paid_price !== b.paid_price) return b.paid_price - a.paid_price;
    }

    const dateCmp = b.recorded_date.localeCompare(a.recorded_date);
    if (dateCmp !== 0) return dateCmp;

    const timeCmp = (b.recorded_time ?? '').localeCompare(a.recorded_time ?? '');
    if (timeCmp !== 0) return timeCmp;

    if (a.firefly_account_id !== b.firefly_account_id) {
      return a.firefly_account_id - b.firefly_account_id;
    }

    return b.id - a.id;
  });
  return copy;
}

export function getMultiEntryTripKeys(records: PriceRecord[]): Set<string> {
  const counts = new Map<string, number>();
  for (const rec of records) {
    const key = getRecordTripKey(rec);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const multi = new Set<string>();
  for (const [key, count] of counts.entries()) {
    if (count >= 2) multi.add(key);
  }
  return multi;
}

export function groupPriceHistoryRecords(
  records: PriceRecord[],
  sortMode: PriceHistorySortMode
): PriceHistorySegment[] {
  const sorted = sortPriceRecords(records, sortMode);
  if (sorted.length === 0) return [];

  if (sortMode !== 'newest') {
    return sorted.map(rec => ({
      tripKey: getRecordTripKey(rec),
      isMultiEntryTrip: false,
      storeName: rec.store_name || `Store #${rec.firefly_account_id}`,
      recordedDate: rec.recorded_date,
      recordedTime: rec.recorded_time ?? null,
      records: [rec],
    }));
  }

  const segments: PriceHistorySegment[] = [];
  for (const rec of sorted) {
    const tripKey = getRecordTripKey(rec);
    const prev = segments[segments.length - 1];
    if (prev && prev.tripKey === tripKey) {
      prev.records.push(rec);
      prev.isMultiEntryTrip = prev.records.length >= 2;
    } else {
      segments.push({
        tripKey,
        isMultiEntryTrip: false,
        storeName: rec.store_name || `Store #${rec.firefly_account_id}`,
        recordedDate: rec.recorded_date,
        recordedTime: rec.recorded_time ?? null,
        records: [rec],
      });
    }
  }
  return segments;
}

import { PriceRecord } from '../../types';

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

/**
 * Groups price records by shopping trip `(date, time, store)` ordered newest-first,
 * while sorting splits inside each trip by `paid_price` ascending so partial
 * boundary splits appear adjacent at the top of their transaction group.
 */
export function groupPriceHistoryRecords(
  records: PriceRecord[]
): PriceHistorySegment[] {
  if (records.length === 0) return [];

  const sortedByTripTime = [...records].sort((a, b) => {
    const dateCmp = b.recorded_date.localeCompare(a.recorded_date);
    if (dateCmp !== 0) return dateCmp;

    const timeCmp = (b.recorded_time ?? '').localeCompare(a.recorded_time ?? '');
    if (timeCmp !== 0) return timeCmp;

    if (a.firefly_account_id !== b.firefly_account_id) {
      return a.firefly_account_id - b.firefly_account_id;
    }

    return b.id - a.id;
  });

  const segments: PriceHistorySegment[] = [];
  for (const rec of sortedByTripTime) {
    const tripKey = getRecordTripKey(rec);
    const prev = segments[segments.length - 1];
    if (prev && prev.tripKey === tripKey) {
      prev.records.push(rec);
      prev.isMultiEntryTrip = true;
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

  for (const segment of segments) {
    if (segment.records.length > 1) {
      segment.records.sort((a, b) => {
        if (a.paid_price !== b.paid_price) return a.paid_price - b.paid_price;
        return a.id - b.id;
      });
    }
  }

  return segments;
}

import { describe, expect, it } from 'bun:test';
import {
  allocateCents,
  applyParsedReceiptToDraft,
  createInitialDraft,
  formatEurCents,
  formatPriceInput,
  parseArtistTitleFromTrackName,
  parseEurToCents,
  resolveSubmitGroupTitle,
  todayIsoDate,
} from './musicOrderUtils';

describe('musicOrderUtils', () => {
  it('parses EUR inputs into integer cents and rejects invalid or negative values', () => {
    expect(parseEurToCents('2.44')).toBe(244);
    expect(parseEurToCents('1,98')).toBe(198);
    expect(parseEurToCents('€10')).toBe(1000);
    expect(parseEurToCents(' 0.99 ')).toBe(99);
    expect(parseEurToCents('0')).toBe(0);
    expect(parseEurToCents('-1.00')).toBeNull();
    expect(parseEurToCents('')).toBeNull();
    expect(parseEurToCents('abc')).toBeNull();
  });

  it('formats cents cleanly as currency and editable price strings', () => {
    expect(formatEurCents(244)).toBe('€2.44');
    expect(formatEurCents(0)).toBe('€0.00');
    expect(formatPriceInput(244)).toBe('2.44');
    expect(formatPriceInput(5)).toBe('0.05');
  });

  it('allocates cents evenly and proportionally with exact sum', () => {
    expect(allocateCents(301, [1, 1])).toEqual([151, 150]);

    const tx = allocateCents(2438, Array(14).fill(224));
    expect(tx.reduce((a, b) => a + b, 0)).toBe(2438);
    expect(tx.filter((c) => c === 175)).toHaveLength(2);
    expect(tx.filter((c) => c === 174)).toHaveLength(12);

    const bpWeights = Array.from({ length: 26 }, (_, i) => (i >= 13 && i <= 17 ? 149 : 150));
    const bp = allocateCents(4752, bpWeights);
    expect(bp.reduce((a, b) => a + b, 0)).toBe(4752);

    // Zero weights fall back to equal split
    expect(allocateCents(10, [0, 0, 0])).toEqual([4, 3, 3]);
  });

  it('resolves group_title to null for 1 track and "Acquisto tracce" for >= 2 tracks unless overridden', () => {
    expect(resolveSubmitGroupTitle('', 1)).toBeNull();
    expect(resolveSubmitGroupTitle('   ', 1)).toBeNull();
    expect(resolveSubmitGroupTitle('Custom Album Order', 1)).toBe('Custom Album Order');
    expect(resolveSubmitGroupTitle('', 2)).toBe('Acquisto tracce');
    expect(resolveSubmitGroupTitle('  ', 5)).toBe('Acquisto tracce');
    expect(resolveSubmitGroupTitle('Weekend Crate', 3)).toBe('Weekend Crate');
  });

  it('applies parsed receipt fields into draft while preserving source_account_id', () => {
    const initial = createInitialDraft(217);
    const next = applyParsedReceiptToDraft(initial, {
      store_account_id: 6291814,
      provider: 'beatport',
      purchase_date: '2026-11-01',
      purchase_time: '01:03',
      external_order_id: '62683259',
      group_title: 'Acquisto tracce',
      total_cents: 366,
      tracks: [
        {
          position: 0,
          track_name: 'Artist A - Track A',
          artist: 'Artist A',
          title: 'Track A',
          audio_format: 'FLAC',
          item_kind: 'track',
          amount_cents: 183,
        },
        {
          position: 1,
          track_name: 'Artist B - Track B',
          artist: 'Artist B',
          title: 'Track B',
          audio_format: 'FLAC',
          item_kind: 'track',
          amount_cents: 183,
        },
      ],
      warnings: [],
      duplicate_warning: null,
    });

    expect(next.source_account_id).toBe(217);
    expect(next.purchase_date).toBe('2026-11-01');
    expect(next.purchase_time).toBe('01:03');
    expect(next.external_order_id).toBe('62683259');
    expect(next.group_title).toBe('Acquisto tracce');
    expect(next.tracks).toHaveLength(2);
    expect(next.tracks[0].track_name).toBe('Artist A - Track A');
    expect(next.tracks[0].price_input).toBe('1.83');
    expect(next.tracks[1].audio_format).toBe('FLAC');
  });

  it('extracts artist/title cleanly and formats todayIsoDate in local time', () => {
    expect(parseArtistTitleFromTrackName('Artist - Title')).toEqual({
      artist: 'Artist',
      title: 'Title',
    });
    expect(parseArtistTitleFromTrackName('No Separator Title')).toEqual({
      artist: null,
      title: null,
    });
    expect(parseArtistTitleFromTrackName(' - Empty Artist')).toEqual({
      artist: null,
      title: null,
    });

    const local = new Date();
    const expected = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(
      2,
      '0'
    )}-${String(local.getDate()).padStart(2, '0')}`;
    expect(todayIsoDate()).toBe(expected);
  });
});

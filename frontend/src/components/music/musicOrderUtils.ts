import type { MusicOrderParseResponse, MusicTrackKind } from '../../types';

export interface DraftMusicTrack {
  key: string;
  track_name: string;
  artist: string | null;
  title: string | null;
  audio_format: string;
  item_kind: MusicTrackKind;
  price_input: string;
}

export interface MusicOrderDraft {
  source_account_id: number | '';
  purchase_date: string;
  purchase_time: string;
  group_title: string;
  group_title_touched: boolean;
  external_order_id: string;
  notes: string;
  tracks: DraftMusicTrack[];
}

let trackKeyCounter = 0;

export function nextTrackKey(): string {
  trackKeyCounter += 1;
  return `track-${trackKeyCounter}`;
}

export function createEmptyTrack(): DraftMusicTrack {
  return {
    key: nextTrackKey(),
    track_name: '',
    artist: null,
    title: null,
    audio_format: '',
    item_kind: 'track',
    price_input: '',
  };
}

export function todayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseArtistTitleFromTrackName(trackName: string): {
  artist: string | null;
  title: string | null;
} {
  const clean = trackName.trim();
  const sepIdx = clean.indexOf(' - ');
  if (sepIdx <= 0) {
    return { artist: null, title: null };
  }
  const artist = clean.slice(0, sepIdx).trim();
  const title = clean.slice(sepIdx + 3).trim();
  if (!artist || !title) {
    return { artist: null, title: null };
  }
  return { artist, title };
}

export function createInitialDraft(sourceAccountId: number | '' = ''): MusicOrderDraft {
  return {
    source_account_id: sourceAccountId,
    purchase_date: todayIsoDate(),
    purchase_time: '',
    group_title: '',
    group_title_touched: false,
    external_order_id: '',
    notes: '',
    tracks: [createEmptyTrack()],
  };
}

export function parseEurToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/€/g, '').replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || !/^-?\d+(?:\.\d{1,4})?$/.test(cleaned)) {
    return null;
  }
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 100);
}

export function formatPriceInput(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function formatEurCents(cents: number): string {
  return `€${formatPriceInput(cents)}`;
}

/**
 * Allocate `totalCents` across items using Hamilton largest-remainder integer math.
 */
export function allocateCents(totalCents: number, weights: number[]): number[] {
  if (totalCents < 0 || weights.length === 0) return [];
  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? Math.round(w) : 0));
  const weightSum = safeWeights.reduce((acc, w) => acc + w, 0);
  const effective = weightSum > 0 ? safeWeights : safeWeights.map(() => 1);
  const effectiveSum = effective.reduce((acc, w) => acc + w, 0);

  const base = effective.map((w) => Math.floor((totalCents * w) / effectiveSum));
  const remainder = totalCents - base.reduce((acc, v) => acc + v, 0);
  if (remainder === 0) return base;

  const indexed = effective.map((w, idx) => ({
    idx,
    rem: (totalCents * w) % effectiveSum,
  }));
  indexed.sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : a.idx - b.idx));
  for (let i = 0; i < remainder; i += 1) {
    base[indexed[i].idx] += 1;
  }
  return base;
}

export function resolveSubmitGroupTitle(
  groupTitle: string,
  trackCount: number
): string | null {
  const clean = groupTitle.trim();
  if (clean) return clean;
  return trackCount >= 2 ? 'Acquisto tracce' : null;
}

export function syncAutoGroupTitle(
  currentDraft: MusicOrderDraft,
  nextTracks: DraftMusicTrack[]
): string {
  if (currentDraft.group_title_touched) {
    return currentDraft.group_title;
  }
  return nextTracks.length >= 2 ? 'Acquisto tracce' : '';
}

export function applyParsedReceiptToDraft(
  prev: MusicOrderDraft,
  parsed: MusicOrderParseResponse
): MusicOrderDraft {
  const mappedTracks: DraftMusicTrack[] =
    parsed.tracks.length > 0
      ? parsed.tracks.map((t) => ({
          key: nextTrackKey(),
          track_name: t.track_name,
          artist: t.artist ?? null,
          title: t.title ?? null,
          audio_format: t.audio_format ?? '',
          item_kind: t.item_kind,
          price_input: formatPriceInput(t.amount_cents),
        }))
      : [createEmptyTrack()];

  const resolvedTitle =
    parsed.group_title ?? (mappedTracks.length >= 2 ? 'Acquisto tracce' : '');

  return {
    ...prev,
    purchase_date: parsed.purchase_date,
    purchase_time: parsed.purchase_time ?? '',
    group_title: resolvedTitle,
    group_title_touched: false,
    external_order_id: parsed.external_order_id ?? '',
    tracks: mappedTracks,
  };
}

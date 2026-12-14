import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Calculator, Plus, Send, Trash2 } from 'lucide-react';
import type { FireflyAssetAccount, MusicStoreInfo, MusicTrackKind } from '../../types';
import {
  allocateCents,
  createEmptyTrack,
  formatEurCents,
  formatPriceInput,
  MusicOrderDraft,
  parseArtistTitleFromTrackName,
  parseEurToCents,
  syncAutoGroupTitle,
} from './musicOrderUtils';

interface MusicOrderFormProps {
  store: MusicStoreInfo;
  assetAccounts: FireflyAssetAccount[];
  draft: MusicOrderDraft;
  onDraftChange: (next: MusicOrderDraft) => void;
  onSubmit: (e: React.FormEvent) => void;
  submitting: boolean;
  error: string | null;
  resetToken?: number;
}

export const MusicOrderForm: React.FC<MusicOrderFormProps> = ({
  store,
  assetAccounts,
  draft,
  onDraftChange,
  onSubmit,
  submitting,
  error,
  resetToken,
}) => {
  const [distributeTotalInput, setDistributeTotalInput] = useState('');
  const [distributionError, setDistributionError] = useState<string | null>(null);

  useEffect(() => {
    if (resetToken === undefined) return;
    setDistributeTotalInput('');
    setDistributionError(null);
  }, [resetToken]);

  const totalCents = useMemo(() => {
    return draft.tracks.reduce((sum, track) => {
      const cents = parseEurToCents(track.price_input);
      return sum + (cents && cents > 0 ? cents : 0);
    }, 0);
  }, [draft.tracks]);

  const handleTrackChange = (
    index: number,
    patch: Partial<MusicOrderDraft['tracks'][number]>
  ) => {
    const nextTracks = draft.tracks.map((track, idx) =>
      idx === index ? { ...track, ...patch } : track
    );
    onDraftChange({ ...draft, tracks: nextTracks });
  };

  const handleAddTrack = () => {
    const nextTracks = [...draft.tracks, createEmptyTrack()];
    onDraftChange({
      ...draft,
      tracks: nextTracks,
      group_title: syncAutoGroupTitle(draft, nextTracks),
    });
  };

  const handleRemoveTrack = (index: number) => {
    if (draft.tracks.length <= 1) return;
    const nextTracks = draft.tracks.filter((_, idx) => idx !== index);
    onDraftChange({
      ...draft,
      tracks: nextTracks,
      group_title: syncAutoGroupTitle(draft, nextTracks),
    });
  };

  const handleDistribute = (mode: 'equal' | 'proportional') => {
    setDistributionError(null);
    const targetCents = parseEurToCents(distributeTotalInput);
    if (targetCents === null || targetCents <= 0) {
      setDistributionError('Enter a positive EUR total to distribute.');
      return;
    }
    if (targetCents < draft.tracks.length) {
      setDistributionError(
        `Total must be at least ${formatEurCents(draft.tracks.length)} (€0.01 per track).`
      );
      return;
    }

    let weights: number[];
    if (mode === 'equal') {
      weights = draft.tracks.map(() => 1);
    } else {
      const rawWeights = draft.tracks.map((t) => parseEurToCents(t.price_input));
      if (rawWeights.some((c) => c === null || c <= 0)) {
        setDistributionError(
          'Enter a positive price on every track before splitting proportionally, or use Split Equally.'
        );
        return;
      }
      weights = rawWeights as number[];
    }

    const allocated = allocateCents(targetCents, weights);
    const nextTracks = draft.tracks.map((t, idx) => ({
      ...t,
      price_input: formatPriceInput(allocated[idx] ?? 0),
    }));
    onDraftChange({ ...draft, tracks: nextTracks });
  };

  return (
    <form
      onSubmit={onSubmit}
      className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
        <div>
          <h2 className="text-base font-bold text-slate-900">
            Order Details — {store.name}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {draft.tracks.length === 1
              ? 'Single-track order: Firefly group title stays omitted so the track name is shown directly.'
              : `Multi-track order (${draft.tracks.length} splits): defaults to "Acquisto tracce" on Firefly III.`}
          </p>
        </div>
        <div className="text-right">
          <span className="text-[11px] uppercase tracking-wider font-semibold text-slate-400 block">
            Order Total
          </span>
          <span className="text-lg font-bold text-slate-900 tabular-nums">
            {formatEurCents(totalCents)}
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Header metadata grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div>
          <label
            htmlFor="music-source-account"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Source Asset Account *
          </label>
          <select
            id="music-source-account"
            value={draft.source_account_id}
            onChange={(e) =>
              onDraftChange({
                ...draft,
                source_account_id: e.target.value ? Number(e.target.value) : '',
              })
            }
            required
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
          >
            <option value="">Select source account...</option>
            {assetAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="music-purchase-date"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Purchase Date *
          </label>
          <input
            id="music-purchase-date"
            type="date"
            required
            value={draft.purchase_date}
            onChange={(e) => onDraftChange({ ...draft, purchase_date: e.target.value })}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div>
          <label
            htmlFor="music-purchase-time"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Time (optional)
          </label>
          <input
            id="music-purchase-time"
            type="time"
            value={draft.purchase_time}
            onChange={(e) => onDraftChange({ ...draft, purchase_time: e.target.value })}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div>
          <label
            htmlFor="music-group-title"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Group Title (optional)
          </label>
          <input
            id="music-group-title"
            type="text"
            value={draft.group_title}
            placeholder={
              draft.tracks.length >= 2
                ? 'Acquisto tracce'
                : 'Omitted for single-track orders'
            }
            onChange={(e) =>
              onDraftChange({
                ...draft,
                group_title: e.target.value,
                group_title_touched: true,
              })
            }
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div>
          <label
            htmlFor="music-external-order-id"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            External Order / Invoice ID
          </label>
          <input
            id="music-external-order-id"
            type="text"
            value={draft.external_order_id}
            placeholder="Optional order reference..."
            onChange={(e) =>
              onDraftChange({ ...draft, external_order_id: e.target.value })
            }
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>

        <div>
          <label
            htmlFor="music-order-notes"
            className="block text-xs font-semibold text-slate-700 mb-1"
          >
            Notes
          </label>
          <input
            id="music-order-notes"
            type="text"
            value={draft.notes}
            placeholder="Optional notes..."
            onChange={(e) => onDraftChange({ ...draft, notes: e.target.value })}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>
      </div>

      {/* Total distribution helper */}
      <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <Calculator className="w-4 h-4 text-slate-500 shrink-0" />
          <label htmlFor="music-distribute-total" className="font-semibold text-slate-700">
            Distribute Total (€)
          </label>
          <input
            id="music-distribute-total"
            type="text"
            inputMode="decimal"
            value={distributeTotalInput}
            onChange={(e) => setDistributeTotalInput(e.target.value)}
            placeholder="e.g. 24.38"
            className="w-28 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white font-medium focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleDistribute('equal')}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 transition cursor-pointer"
          >
            Split Equally
          </button>
          <button
            type="button"
            onClick={() => handleDistribute('proportional')}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 transition cursor-pointer"
          >
            Split Proportionally
          </button>
        </div>
      </div>
      {distributionError && (
        <p className="text-xs text-rose-600 -mt-3">{distributionError}</p>
      )}

      {/* Track rows */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tracks ({draft.tracks.length})
          </h3>
          <button
            type="button"
            onClick={handleAddTrack}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Track
          </button>
        </div>

        <div className="space-y-2.5">
          {draft.tracks.map((track, idx) => (
            <div
              key={track.key}
              className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end p-3 rounded-xl border border-slate-200 bg-slate-50/50"
            >
              <div className="md:col-span-5">
                <label
                  htmlFor={`track-name-${track.key}`}
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Track #{idx + 1} Name *
                </label>
                <input
                  id={`track-name-${track.key}`}
                  type="text"
                  required
                  value={track.track_name}
                  placeholder="Artist - Track Title"
                  onChange={(e) => {
                    const value = e.target.value;
                    const { artist, title } = parseArtistTitleFromTrackName(value);
                    handleTrackChange(idx, { track_name: value, artist, title });
                  }}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor={`track-kind-${track.key}`}
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Type
                </label>
                <select
                  id={`track-kind-${track.key}`}
                  value={track.item_kind}
                  onChange={(e) =>
                    handleTrackChange(idx, {
                      item_kind: e.target.value as MusicTrackKind,
                    })
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  <option value="track">Track</option>
                  <option value="album">Album</option>
                </select>
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor={`track-format-${track.key}`}
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Format
                </label>
                <input
                  id={`track-format-${track.key}`}
                  type="text"
                  value={track.audio_format}
                  placeholder="FLAC / WAV"
                  onChange={(e) =>
                    handleTrackChange(idx, { audio_format: e.target.value })
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor={`track-price-${track.key}`}
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Price (€) *
                </label>
                <input
                  id={`track-price-${track.key}`}
                  type="text"
                  inputMode="decimal"
                  required
                  value={track.price_input}
                  placeholder="1.99"
                  onChange={(e) =>
                    handleTrackChange(idx, { price_input: e.target.value })
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm bg-white font-semibold tabular-nums focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="md:col-span-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => handleRemoveTrack(idx)}
                  disabled={draft.tracks.length <= 1}
                  aria-label={`Remove track ${idx + 1}`}
                  className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Firefly convention summary + submit */}
      <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          Posts 1 withdrawal transaction with{' '}
          <strong className="text-slate-700">{draft.tracks.length}</strong>{' '}
          {draft.tracks.length === 1 ? 'split' : 'splits'}, category{' '}
          <span className="font-mono text-slate-700">Music</span>, tags{' '}
          <span className="font-mono text-slate-700">DJ, Track</span>.
        </div>

        <button
          type="submit"
          disabled={submitting || !draft.source_account_id}
          className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Send className="w-4 h-4" />
          <span>
            {submitting
              ? 'Creating Transaction...'
              : `Create Transaction in Firefly (${formatEurCents(totalCents)})`}
          </span>
        </button>
      </div>
    </form>
  );
};

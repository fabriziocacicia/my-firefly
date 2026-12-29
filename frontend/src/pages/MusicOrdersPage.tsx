import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  History,
  Info,
  Music,
  PlusCircle,
  Store,
} from 'lucide-react';
import { api } from '../api/client';
import { queryKeys } from '../lib/queryKeys';
import { BulkReceiptImportPanel } from '../components/music/BulkReceiptImportPanel';
import { MusicOrderForm } from '../components/music/MusicOrderForm';
import { MusicOrdersHistoryTab } from '../components/music/MusicOrdersHistoryTab';
import {
  applyParsedReceiptToDraft,
  createInitialDraft,
  formatEurCents,
  MusicOrderDraft,
  parseEurToCents,
  resolveSubmitGroupTitle,
} from '../components/music/musicOrderUtils';
import type {
  MusicOrderParseResponse,
  MusicOrderRead,
  MusicStoreInfo,
} from '../types';

interface MusicOrdersPageProps {
  activeSubTab?: 'new' | 'history';
  onSubTabChange?: (tab: 'new' | 'history') => void;
  onNavigateToAccounts?: () => void;
}

export const MusicOrdersPage: React.FC<MusicOrdersPageProps> = ({
  activeSubTab,
  onSubTabChange,
  onNavigateToAccounts,
}) => {
  const [stores, setStores] = useState<MusicStoreInfo[]>([]);
  const [storesLoading, setStoresLoading] = useState(true);
  const [storeError, setStoreError] = useState<string | null>(null);
  const assets = useQuery({
    queryKey: queryKeys.assetAccounts.all,
    queryFn: api.firefly.getAssetAccounts,
  });

  const [localSubTab, setLocalSubTab] = useState<'new' | 'history'>('new');
  const subTab = activeSubTab ?? localSubTab;
  const setSubTab = (next: 'new' | 'history') => {
    if (onSubTabChange) {
      onSubTabChange(next);
    } else {
      setLocalSubTab(next);
    }
  };
  const [selectedStoreId, setSelectedStoreId] = useState<number | ''>('');
  const [draft, setDraft] = useState<MusicOrderDraft>(() => createInitialDraft());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<MusicOrderRead | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [formResetToken, setFormResetToken] = useState(0);
  const selectedStoreIdRef = useRef<number | ''>(selectedStoreId);
  const defaultAccountApplied = useRef(false);

  useEffect(() => {
    selectedStoreIdRef.current = selectedStoreId;
  }, [selectedStoreId]);

  useEffect(() => {
    if (assets.isFetching || !assets.isSuccess) return;
    const accounts = assets.data;
    const preferred = accounts.find(a => a.asset_type !== 'meal_voucher') ?? accounts[0];
    const initialId = defaultAccountApplied.current ? '' : preferred?.id;
    if (preferred) defaultAccountApplied.current = true;
    setDraft(prev => {
      if (prev.source_account_id) {
        return accounts.some(a => a.id === prev.source_account_id)
          ? prev
          : { ...prev, source_account_id: '' };
      }
      return initialId ? { ...prev, source_account_id: initialId } : prev;
    });
  }, [assets.data, assets.isFetching, assets.isSuccess]);

  useEffect(() => {
    let active = true;

    api.musicOrders.listStores()
      .then((storeRows) => {
        if (!active) return;
        setStores(storeRows);
        if (storeRows.length > 0) {
          setSelectedStoreId((prev) => {
            const next =
              prev && storeRows.some((s) => s.id === prev) ? prev : storeRows[0].id;
            selectedStoreIdRef.current = next;
            return next;
          });
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setStoreError(err instanceof Error && err.message ? err.message : 'Failed to load music stores.');
      })
      .finally(() => {
        if (active) setStoresLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const selectedStore = useMemo(
    () => stores.find((s) => s.id === selectedStoreId) ?? null,
    [stores, selectedStoreId]
  );

  const handleReceiptParsed = (parsed: MusicOrderParseResponse) => {
    if (parsed.store_account_id !== selectedStoreIdRef.current) {
      return;
    }
    setDraft((prev) => applyParsedReceiptToDraft(prev, parsed));
    setDuplicateWarning(parsed.duplicate_warning ?? null);
    setParseWarnings(parsed.warnings ?? []);
    setSubmitError(null);
    setCreatedOrder(null);
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !selectedStore) return;
    setSubmitError(null);
    setCreatedOrder(null);

    if (!draft.source_account_id) {
      setSubmitError('Please select a source asset account.');
      return;
    }

    const parsedTracks = [];
    for (let i = 0; i < draft.tracks.length; i += 1) {
      const t = draft.tracks[i];
      const cleanName = t.track_name.trim();
      if (!cleanName) {
        setSubmitError(`Track #${i + 1} needs a track name.`);
        return;
      }
      const cents = parseEurToCents(t.price_input);
      if (cents === null || cents <= 0) {
        setSubmitError(`Track #${i + 1} needs a positive EUR price.`);
        return;
      }
      parsedTracks.push({
        track_name: cleanName,
        artist: t.artist,
        title: t.title,
        audio_format: t.audio_format.trim() || null,
        item_kind: t.item_kind,
        amount_cents: cents,
      });
    }

    setSubmitting(true);
    try {
      const created = await api.musicOrders.create({
        store_account_id: selectedStore.id,
        source_account_id: Number(draft.source_account_id),
        purchase_date: draft.purchase_date,
        purchase_time: draft.purchase_time.trim() || null,
        group_title: resolveSubmitGroupTitle(draft.group_title, parsedTracks.length),
        external_order_id: draft.external_order_id.trim() || null,
        notes: draft.notes.trim() || null,
        tracks: parsedTracks,
      });
      setCreatedOrder(created);
      setDuplicateWarning(null);
      setParseWarnings([]);
      setHistoryRefreshToken((n) => n + 1);
      setFormResetToken((n) => n + 1);
      setDraft(createInitialDraft(draft.source_account_id));
    } catch (err: any) {
      setSubmitError(err?.message || 'Failed to create music order in Firefly III.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 sm:pb-5 border-b border-slate-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
            <Music className="w-6 h-6 text-rose-600" />
            <span>Music Orders</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Create multi-track digital music transactions in Firefly III and manage historical orders across your configured stores.
          </p>
        </div>

        {stores.length > 0 && (
          <div className="inline-flex bg-slate-100 p-1 rounded-xl text-xs font-semibold">
            <button
              type="button"
              onClick={() => setSubTab('new')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition cursor-pointer ${
                subTab === 'new'
                  ? 'bg-white text-rose-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              New Order
            </button>
            <button
              type="button"
              onClick={() => setSubTab('history')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition cursor-pointer ${
                subTab === 'history'
                  ? 'bg-white text-rose-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Orders History
            </button>
          </div>
        )}
      </div>

      {(storeError || assets.error) && (
        <div
          role="alert"
          className="mt-6 p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          {storeError && <span>{storeError}</span>}
          {assets.error && <span>Failed to load asset accounts: {assets.error.message}</span>}
        </div>
      )}

      {storesLoading ? (
        <div className="py-16 text-center text-sm text-slate-400">
          Loading configured music stores...
        </div>
      ) : storeError ? null : stores.length === 0 ? (
        <div className="mt-8 bg-white rounded-2xl border border-slate-200 p-8 text-center max-w-xl mx-auto shadow-xs">
          <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3">
            <Store className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-slate-900">
            No music stores configured yet
          </h2>
          <p className="text-sm text-slate-500 mt-1.5">
            Classify Beatport, Traxsource, Qobuz, or Bandcamp as <strong>Music Store</strong> in Accounts & Chains to start adding or syncing music orders.
          </p>
          {onNavigateToAccounts && (
            <button
              type="button"
              onClick={onNavigateToAccounts}
              className="mt-5 px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
            >
              Go to Accounts & Chains
            </button>
          )}
        </div>
      ) : subTab === 'new' && selectedStore ? (
        <div className="mt-6 space-y-5">
          {/* Store selector & contextual hint */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="sm:max-w-xs w-full">
                <label
                  htmlFor="music-store-select"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Music Store
                </label>
                <select
                  id="music-store-select"
                  value={selectedStoreId}
                  onChange={(e) => {
                    const nextStoreId = Number(e.target.value);
                    selectedStoreIdRef.current = nextStoreId;
                    setSelectedStoreId(nextStoreId);
                    setSubmitError(null);
                    setCreatedOrder(null);
                    setDuplicateWarning(null);
                    setParseWarnings([]);
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  {stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-xs text-slate-500">
                Provider:{' '}
                <span className="font-semibold text-slate-800 uppercase">
                  {selectedStore.provider}
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200/80 text-xs text-rose-900 flex items-start gap-2">
              <Info className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{selectedStore.import_hint}</span>
            </div>
          </div>

          {selectedStore.supports_bulk_import && (
            <BulkReceiptImportPanel
              key={selectedStore.id}
              store={selectedStore}
              onParsed={handleReceiptParsed}
            />
          )}

          {duplicateWarning && (
            <div
              role="status"
              className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{duplicateWarning}</span>
            </div>
          )}

          {parseWarnings.length > 0 && (
            <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
              {parseWarnings.map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
            </div>
          )}

          {createdOrder && (
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>
                Created Firefly transaction <strong>#{createdOrder.firefly_transaction_id}</strong> on{' '}
                <strong>{createdOrder.store_name}</strong> ({createdOrder.tracks.length}{' '}
                {createdOrder.tracks.length === 1 ? 'track' : 'tracks'},{' '}
                <strong>{formatEurCents(createdOrder.total_cents)}</strong>).
              </span>
            </div>
          )}

          <MusicOrderForm
            store={selectedStore}
            assetAccounts={assets.data ?? []}
            draft={draft}
            onDraftChange={setDraft}
            onSubmit={handleSubmitOrder}
            submitting={submitting}
            error={submitError}
            resetToken={formResetToken}
          />
        </div>
      ) : (
        <MusicOrdersHistoryTab
          stores={stores}
          refreshToken={historyRefreshToken}
        />
      )}
    </div>
  );
};

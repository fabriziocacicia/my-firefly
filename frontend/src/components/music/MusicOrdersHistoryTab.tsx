import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Disc3,
  Eye,
  EyeOff,
  RefreshCw,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  MusicOrderRead,
  MusicOrderSyncResponse,
  MusicStoreInfo,
} from '../../types';
import { getMusicStoreProviderLabel } from '../accounts/roleUtils';
import { formatEurCents } from './musicOrderUtils';

interface MusicOrdersHistoryTabProps {
  stores: MusicStoreInfo[];
  refreshToken: number;
}

export const MusicOrdersHistoryTab: React.FC<MusicOrdersHistoryTabProps> = ({
  stores,
  refreshToken,
}) => {
  const [orders, setOrders] = useState<MusicOrderRead[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [storeFilter, setStoreFilter] = useState<string>('all');
  const [includeExcluded, setIncludeExcluded] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({});
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<MusicOrderSyncResponse | null>(null);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const requestIdRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const loadOrders = useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++requestIdRef.current;

    setLoading(true);
    setError(null);
    try {
      const data = await api.musicOrders.list({
        store_account_id: storeFilter === 'all' ? undefined : Number(storeFilter),
        include_excluded: includeExcluded,
        signal: controller.signal,
      });
      if (controller.signal.aborted || requestId !== requestIdRef.current) {
        return;
      }
      setOrders(data);
    } catch (err: any) {
      if (
        controller.signal.aborted ||
        err?.name === 'AbortError' ||
        requestId !== requestIdRef.current
      ) {
        return;
      }
      setError(err?.message || 'Failed to load music orders.');
    } finally {
      if (!controller.signal.aborted && requestId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [storeFilter, includeExcluded]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders, refreshToken]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      const res = await api.musicOrders.sync();
      setSyncResult(res);
      await loadOrders();
    } catch (err: any) {
      setError(err?.message || 'Failed to sync historical orders from Firefly III.');
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleExcluded = async (order: MusicOrderRead) => {
    setUpdatingId(order.id);
    setError(null);
    try {
      const updated = await api.musicOrders.update(order.id, {
        is_excluded: !order.is_excluded,
      });
      setOrders((prev) => {
        const mapped = prev.map((o) => (o.id === updated.id ? updated : o));
        return includeExcluded ? mapped : mapped.filter((o) => !o.is_excluded);
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to update order exclusion status.');
    } finally {
      setUpdatingId(null);
    }
  };

  const toggleExpanded = (id: number) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="mt-6 space-y-5">
      {/* Toolbar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label htmlFor="history-store-filter" className="sr-only">
              Filter by store
            </label>
            <select
              id="history-store-filter"
              aria-label="Filter by store"
              value={storeFilter}
              onChange={(e) => setStoreFilter(e.target.value)}
              className="px-3 py-2 border border-slate-300 rounded-lg text-xs font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-rose-500"
            >
              <option value="all">All Music Stores</option>
              {stores.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeExcluded}
              onChange={(e) => setIncludeExcluded(e.target.checked)}
              className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
            />
            <span>Show excluded orders</span>
          </label>
        </div>

        <button
          type="button"
          onClick={handleSync}
          disabled={syncing}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold shadow-xs transition cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>
            {syncing ? 'Syncing from Firefly...' : 'Sync Historical Orders from Firefly'}
          </span>
        </button>
      </div>

      {syncResult && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <span>
            Scanned <strong>{syncResult.stores_scanned}</strong> stores:{' '}
            <strong>{syncResult.created} created</strong>,{' '}
            <strong>{syncResult.updated} updated</strong>,{' '}
            <strong>{syncResult.unchanged} unchanged</strong>,{' '}
            <strong>{syncResult.skipped_non_track} non-track skipped</strong>.
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-400">
          Loading music orders...
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
          No music orders recorded yet. Create a new order or click{' '}
          <strong>Sync Historical Orders from Firefly</strong> to import your existing transactions.
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const expanded = Boolean(expandedIds[order.id]);
            const trackCount = order.tracks.length;
            const avgCents = trackCount > 0 ? Math.round(order.total_cents / trackCount) : 0;

            return (
              <div
                key={order.id}
                className={`bg-white rounded-2xl border p-4 shadow-xs transition ${
                  order.is_excluded
                    ? 'border-slate-200 bg-slate-50/70 opacity-75'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => toggleExpanded(order.id)}
                      aria-expanded={expanded}
                      aria-label={`${trackCount} ${trackCount === 1 ? 'track' : 'tracks'}`}
                      className="mt-0.5 p-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 transition cursor-pointer shrink-0"
                    >
                      {expanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                    </button>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-slate-900">
                          {order.store_name}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800">
                          {getMusicStoreProviderLabel(order.store_provider)}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            order.origin === 'companion'
                              ? 'bg-indigo-50 text-indigo-700 border border-indigo-200/70'
                              : 'bg-amber-50 text-amber-800 border border-amber-200/70'
                          }`}
                        >
                          {order.origin === 'companion' ? 'Companion' : 'Firefly Import'}
                        </span>
                        {order.is_excluded && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200 text-slate-700">
                            Excluded
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                        <span>
                          {order.purchase_date}
                          {order.purchase_time ? ` · ${order.purchase_time}` : ''}
                        </span>
                        <span className="font-mono">#{order.firefly_transaction_id}</span>
                        {order.source_account_name && <span>{order.source_account_name}</span>}
                        {order.external_order_id && (
                          <span className="font-mono">Order {order.external_order_id}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between md:justify-end gap-4 pl-10 md:pl-0">
                    <div className="text-right">
                      <div className="text-sm font-bold text-slate-900 tabular-nums">
                        {formatEurCents(order.total_cents)}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {trackCount} {trackCount === 1 ? 'track' : 'tracks'} · avg{' '}
                        {formatEurCents(avgCents)}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={updatingId === order.id}
                      onClick={() => handleToggleExcluded(order)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer ${
                        order.is_excluded
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {order.is_excluded ? (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          <span>Include in stats</span>
                        </>
                      ) : (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          <span>Exclude from stats</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5">
                    {order.tracks.map((track, idx) => (
                      <div
                        key={track.id ?? `${order.id}-${idx}`}
                        className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-slate-50 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Disc3 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="font-medium text-slate-800 truncate">
                            {track.track_name}
                          </span>
                          {track.item_kind === 'album' && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-semibold uppercase">
                              Album
                            </span>
                          )}
                          {track.audio_format && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-semibold">
                              {track.audio_format}
                            </span>
                          )}
                        </div>
                        <span className="font-semibold text-slate-900 tabular-nums shrink-0">
                          {formatEurCents(track.amount_cents)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

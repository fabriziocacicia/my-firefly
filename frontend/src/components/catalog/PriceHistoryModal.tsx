import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flame, GitMerge, ThumbsUp, Undo2, X } from 'lucide-react';
import { api } from '../../api/client';
import { useModalBackdropClose } from '../../hooks/useModalBackdropClose';
import { useModalKeyboard } from '../../hooks/useModalKeyboard';
import { DealAnalysis, PriceRecord, Product } from '../../types';
import { ProductPriceChart } from '../charts/ProductPriceChart';
import {
  canSelectForMerge,
  computeSelectedMergeTotal,
  getRecordTripKey,
  groupPriceHistoryRecords,
  isRecordMergeable,
} from './priceHistoryGrouping';
import { SplitPriceEditor } from './SplitPriceEditor';

interface PriceHistoryModalProps {
  isOpen: boolean;
  product: Product | null;
  onClose: () => void;
  onDataChanged: () => Promise<void> | void;
}

interface PriceHistoryRowProps {
  record: PriceRecord;
  productPackageSize?: number;
  insideTripGroup: boolean;
  isSelected: boolean;
  canSelect: boolean;
  isFocused: boolean;
  isMutating: boolean;
  unmergingGroupId: number | null;
  onToggleMergeSelection: (record: PriceRecord) => void;
  onUnmergeGroup: (mergeGroupId: number) => void;
  onSaved: () => void;
  rowRef?: React.Ref<HTMLDivElement>;
}

const PriceHistoryRow: React.FC<PriceHistoryRowProps> = ({
  record,
  productPackageSize,
  insideTripGroup,
  isSelected,
  canSelect,
  isFocused,
  isMutating,
  unmergingGroupId,
  onToggleMergeSelection,
  onUnmergeGroup,
  onSaved,
  rowRef,
}) => {
  const mergeable = isRecordMergeable(record);
  const isMerged = record.merge_group_id != null;

  return (
    <div
      ref={rowRef}
      className={`rounded-lg space-y-2 text-xs transition-colors ${
        insideTripGroup
          ? 'p-2.5 bg-white border border-slate-200/75'
          : 'p-3 bg-slate-50 border border-slate-200/60'
      } ${
        isSelected
          ? 'ring-1 ring-emerald-500 bg-emerald-50/35'
          : isFocused
            ? 'ring-1 ring-emerald-400 bg-emerald-50/25'
            : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          {mergeable && (
            <input
              type="checkbox"
              checked={isSelected}
              disabled={isMutating || (!isSelected && !canSelect)}
              onChange={() => onToggleMergeSelection(record)}
              aria-label={`Select split €${record.paid_price.toFixed(2)} on ${record.recorded_date}`}
              title={
                !isSelected && !canSelect
                  ? 'Only splits from the exact same date, time, and store can be merged'
                  : 'Select split to merge into 1 purchase'
              }
              className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-35 disabled:cursor-not-allowed"
            />
          )}
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-slate-800">
                {record.store_name || `Store #${record.firefly_account_id}`}
              </span>
              {isMerged && (
                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-800 bg-emerald-50 border border-emerald-200/80 font-medium px-1.5 py-0.2 rounded">
                  <GitMerge className="w-2.5 h-2.5" />
                  Merged ({record.merged_split_count || record.merged_part_prices?.length || 2}
                  {record.merged_part_prices && record.merged_part_prices.length > 0
                    ? `: ${record.merged_part_prices.map(p => `€${p.toFixed(2)}`).join(' + ')}`
                    : ' splits'}
                  )
                </span>
              )}
            </div>
            <span className="block text-slate-400 text-[10px]">
              {record.recorded_date}
              {record.recorded_time ? ` · ${record.recorded_time.slice(0, 5)}` : ''}
            </span>
          </div>
        </div>
        <div className="text-right flex items-center gap-2">
          <div className="flex items-center space-x-1.5 justify-end">
            <strong className="text-sm text-slate-900">
              €{record.paid_price.toFixed(2)}
            </strong>
            {record.is_discount && (
              <span className="text-[10px] text-amber-700 bg-amber-100 font-semibold px-1.5 py-0.2 rounded">
                SALE
                {record.regular_price > record.paid_price
                  ? ` (reg €${record.regular_price.toFixed(2)})`
                  : ''}
              </span>
            )}
          </div>
          {isMerged && record.merge_group_id != null && (
            <button
              type="button"
              onClick={() => onUnmergeGroup(record.merge_group_id!)}
              disabled={isMutating}
              title="Split merged entry back into original Firefly splits"
              className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-600 hover:text-rose-700 bg-white border border-slate-200 hover:border-rose-200 px-1.5 py-0.5 rounded transition-colors disabled:opacity-45"
            >
              <Undo2 className="w-2.5 h-2.5" />
              {unmergingGroupId === record.merge_group_id ? 'Restoring...' : 'Unmerge'}
            </button>
          )}
        </div>
      </div>
      <SplitPriceEditor
        priceRecordId={record.id}
        paidPrice={record.paid_price}
        receiptLineTotal={record.receipt_line_total}
        regularPrice={record.regular_price}
        isDiscount={record.is_discount}
        quantity={record.quantity}
        unit={record.unit}
        packageSize={record.package_size ?? productPackageSize}
        normalizedUnitPrice={record.normalized_unit_price}
        verificationStatus={record.verification_status ?? 'verified'}
        onSaved={onSaved}
      />
    </div>
  );
};

export const PriceHistoryModal: React.FC<PriceHistoryModalProps> = ({
  isOpen,
  product,
  onClose,
  onDataChanged,
}) => {
  const [historyData, setHistoryData] = useState<{
    analysis: DealAnalysis | null;
    records: PriceRecord[];
  } | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedMergeIds, setSelectedMergeIds] = useState<number[]>([]);
  const [mergingSplits, setMergingSplits] = useState(false);
  const [unmergingGroupId, setUnmergingGroupId] = useState<number | null>(null);
  const [focusedTripKey, setFocusedTripKey] = useState<string | null>(null);
  const [focusedRecordId, setFocusedRecordId] = useState<number | null>(null);

  const historySeqRef = useRef(0);
  const loadedProductIdRef = useRef<number | null>(null);
  const historyRowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const loadHistory = useCallback(async (targetProduct: Product, resetView: boolean) => {
    const seq = ++historySeqRef.current;
    if (resetView) {
      setHistoryData(null);
      setSelectedMergeIds([]);
      setFocusedTripKey(null);
      setFocusedRecordId(null);
    }
    setHistoryError(null);
    try {
      const hist = await api.prices.getHistory(targetProduct.id);
      if (seq !== historySeqRef.current) return;
      setHistoryData({ analysis: hist.analysis, records: hist.records });
      setSelectedMergeIds(prev =>
        prev.filter(id => hist.records.some(r => r.id === id && isRecordMergeable(r)))
      );
      setFocusedRecordId(prev =>
        prev != null && hist.records.some(r => r.id === prev) ? prev : null
      );
    } catch (err) {
      if (seq !== historySeqRef.current) return;
      setHistoryError(err instanceof Error ? err.message : 'Failed to load price history');
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !product) {
      loadedProductIdRef.current = null;
      return;
    }
    const isSameProduct = loadedProductIdRef.current === product.id;
    loadedProductIdRef.current = product.id;
    loadHistory(product, !isSameProduct);
  }, [isOpen, product, loadHistory]);

  const segments = useMemo(
    () => (historyData?.records ? groupPriceHistoryRecords(historyData.records) : []),
    [historyData?.records]
  );

  const focusedSegment = useMemo(
    () => (focusedTripKey ? segments.find(s => s.tripKey === focusedTripKey) ?? null : null),
    [focusedTripKey, segments]
  );

  const selectedMergeRecords = useMemo(
    () => (historyData?.records ?? []).filter(r => selectedMergeIds.includes(r.id)),
    [historyData?.records, selectedMergeIds]
  );

  const isMutating = mergingSplits || unmergingGroupId !== null;

  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropHandlers = useModalBackdropClose({ onClose, disabled: isMutating });
  useModalKeyboard({
    dialogRef,
    onClose,
    isOpen: isOpen && product !== null,
    disabled: isMutating,
  });

  if (!isOpen || !product) {
    return null;
  }

  const toggleMergeSelection = (record: PriceRecord) => {
    if (isMutating) return;
    if (selectedMergeIds.includes(record.id)) {
      setSelectedMergeIds(prev => prev.filter(id => id !== record.id));
      return;
    }
    if (!canSelectForMerge(record, selectedMergeRecords)) return;
    setSelectedMergeIds(prev => [...prev, record.id]);
  };

  const handleMergeSelected = async () => {
    if (selectedMergeIds.length < 2 || isMutating) return;
    setMergingSplits(true);
    setHistoryError(null);
    try {
      await api.prices.merge(product.id, selectedMergeIds);
      setSelectedMergeIds([]);
      await loadHistory(product, false);
      await onDataChanged();
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Failed to merge selected splits');
    } finally {
      setMergingSplits(false);
    }
  };

  const handleUnmergeGroup = async (mergeGroupId: number) => {
    if (isMutating) return;
    setUnmergingGroupId(mergeGroupId);
    setHistoryError(null);
    try {
      await api.prices.unmerge(mergeGroupId);
      setSelectedMergeIds([]);
      await loadHistory(product, false);
      await onDataChanged();
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Failed to unmerge split group');
    } finally {
      setUnmergingGroupId(null);
    }
  };

  const handleSelectChartRecord = (record: PriceRecord) => {
    const tripKey = getRecordTripKey(record);
    if (
      selectedMergeRecords.length > 0 &&
      getRecordTripKey(selectedMergeRecords[0]) !== tripKey
    ) {
      setSelectedMergeIds([]);
    }
    setFocusedTripKey(tripKey);
    setFocusedRecordId(record.id);
  };

  const handleScrollToFocused = () => {
    if (!focusedSegment) return;
    const targetId =
      focusedRecordId != null && historyRowRefs.current[focusedRecordId]
        ? focusedRecordId
        : focusedSegment.records[0]?.id;
    if (targetId != null) {
      historyRowRefs.current[targetId]?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      {...backdropHandlers}
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        className="relative bg-white rounded-2xl max-w-3xl w-full shadow-xl border border-slate-200 max-h-[85vh] flex flex-col overflow-hidden"
      >
        <div className="flex items-start justify-between px-6 pt-5 pb-3.5 border-b border-slate-100 shrink-0">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{product.name}</h2>
            <p className="text-xs text-slate-500">Price History &amp; Deal Scoring</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-lg font-bold leading-none p-1"
            aria-label="Close modal"
          >
            &times;
          </button>
        </div>

        <div
          className={`px-6 py-4 overflow-y-auto flex-1 ${
            selectedMergeRecords.length > 0 ? 'pb-24 sm:pb-20' : ''
          }`}
        >
          {historyError && (
            <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {historyError}
            </div>
          )}

          {historyData?.analysis && (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-600">
                  Deal Quality Score
                </span>
                {historyData.analysis.deal_rating === 'ALL_TIME_LOW' ? (
                  <span className="inline-flex items-center text-xs font-bold text-rose-700 bg-rose-100 px-2.5 py-0.5 rounded-full">
                    <Flame className="w-3.5 h-3.5 mr-1" /> Historic Low Price!
                  </span>
                ) : historyData.analysis.deal_rating === 'GREAT_DEAL' ? (
                  <span className="inline-flex items-center text-xs font-bold text-emerald-700 bg-emerald-100 px-2.5 py-0.5 rounded-full">
                    <ThumbsUp className="w-3.5 h-3.5 mr-1" /> Great Deal (-
                    {historyData.analysis.discount_pct}%)
                  </span>
                ) : (
                  <span className="text-xs font-medium text-slate-500 bg-slate-200 px-2 py-0.5 rounded-full">
                    Standard Baseline
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div className="p-2 bg-white rounded-lg border border-slate-200/80">
                  <span className="text-slate-400 block text-[10px]">Latest Paid</span>
                  <strong className="text-slate-900 text-sm">
                    €{historyData.analysis.current_price.toFixed(2)}
                  </strong>
                </div>
                <div className="p-2 bg-white rounded-lg border border-slate-200/80">
                  <span className="text-slate-400 block text-[10px]">Normal Baseline</span>
                  <strong className="text-slate-900 text-sm">
                    €{historyData.analysis.baseline_regular_price.toFixed(2)}
                  </strong>
                </div>
                <div className="p-2 bg-white rounded-lg border border-slate-200/80">
                  <span className="text-slate-400 block text-[10px]">All-Time Low</span>
                  <strong className="text-emerald-700 text-sm">
                    €{historyData.analysis.all_time_low.toFixed(2)}
                  </strong>
                </div>
              </div>
            </div>
          )}

          {!historyData ? (
            <div className="mt-4 p-6 rounded-xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-400">
              Loading price history...
            </div>
          ) : (
            <ProductPriceChart
              records={historyData.records}
              analysis={historyData.analysis}
              defaultUnit={product.default_unit}
              onSelectRecord={handleSelectChartRecord}
            />
          )}

          {focusedSegment && (
            <div
              role="region"
              aria-label="Focused transaction from chart"
              className="mt-4 rounded-xl border border-emerald-300/90 bg-emerald-50/40 p-2.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                <div className="flex items-center gap-1.5 text-emerald-950 font-semibold">
                  <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                  <span>
                    Focused from chart · {focusedSegment.storeName} ·{' '}
                    {focusedSegment.recordedDate}
                    {focusedSegment.recordedTime
                      ? ` ${focusedSegment.recordedTime.slice(0, 5)}`
                      : ''}
                  </span>
                  <span className="text-[10px] font-normal text-emerald-700">
                    ({focusedSegment.records.length}{' '}
                    {focusedSegment.records.length === 1 ? 'entry' : 'entries'})
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleScrollToFocused}
                    className="text-[10px] font-medium text-emerald-700 hover:text-emerald-900 hover:underline underline-offset-2"
                  >
                    Show in timeline ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedTripKey(null);
                      setFocusedRecordId(null);
                    }}
                    aria-label="Close focused transaction"
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-600 hover:text-slate-900 hover:bg-white/80 transition-colors"
                  >
                    <X className="w-3 h-3" />
                    Close
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                {focusedSegment.records.map(r => (
                  <PriceHistoryRow
                    key={`focused-${r.id}`}
                    record={r}
                    productPackageSize={product.package_size}
                    insideTripGroup
                    isSelected={selectedMergeIds.includes(r.id)}
                    canSelect={canSelectForMerge(r, selectedMergeRecords)}
                    isFocused={focusedRecordId === r.id}
                    isMutating={isMutating}
                    unmergingGroupId={unmergingGroupId}
                    onToggleMergeSelection={toggleMergeSelection}
                    onUnmergeGroup={handleUnmergeGroup}
                    onSaved={() => loadHistory(product, false)}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="mt-5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Recorded Prices
                {historyData?.records && historyData.records.length > 0 && (
                  <span className="ml-1.5 text-[11px] font-medium text-slate-400 normal-case">
                    ({historyData.records.length})
                  </span>
                )}
              </h3>
            </div>

            {!historyData?.records || historyData.records.length === 0 ? (
              <p className="text-xs text-slate-400">No prices recorded yet.</p>
            ) : (
              segments.map(segment => {
                const renderSegmentRow = (r: PriceRecord, insideTripGroup: boolean) => (
                  <PriceHistoryRow
                    key={r.id}
                    record={r}
                    productPackageSize={product.package_size}
                    insideTripGroup={insideTripGroup}
                    isSelected={selectedMergeIds.includes(r.id)}
                    canSelect={canSelectForMerge(r, selectedMergeRecords)}
                    isFocused={focusedRecordId === r.id}
                    isMutating={isMutating}
                    unmergingGroupId={unmergingGroupId}
                    onToggleMergeSelection={toggleMergeSelection}
                    onUnmergeGroup={handleUnmergeGroup}
                    onSaved={() => loadHistory(product, false)}
                    rowRef={el => {
                      historyRowRefs.current[r.id] = el;
                    }}
                  />
                );

                return segment.isMultiEntryTrip ? (
                  <div
                    key={`trip-${segment.tripKey}`}
                    className="rounded-xl border border-slate-200/90 bg-slate-50/45 p-1.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between px-1.5 pt-0.5 text-[10px] text-slate-500">
                      <span className="font-medium">
                        {segment.storeName} · {segment.recordedDate}
                        {segment.recordedTime ? ` ${segment.recordedTime.slice(0, 5)}` : ''}
                      </span>
                      <span className="text-slate-400">
                        {segment.records.length} entries · Same transaction
                      </span>
                    </div>
                    {segment.records.map(r => renderSegmentRow(r, true))}
                  </div>
                ) : (
                  renderSegmentRow(segment.records[0], false)
                );
              })
            )}
          </div>
        </div>

        {selectedMergeRecords.length > 0 && (
          <div
            role="region"
            aria-label="Merge selected splits"
            aria-live="polite"
            className="absolute bottom-3 right-3 left-3 sm:left-auto sm:bottom-4 sm:right-5 z-20 rounded-xl bg-slate-900 text-white shadow-lg border border-slate-800 px-3.5 py-2.5 flex items-center justify-between sm:justify-start gap-3 text-xs"
          >
            <div className="flex items-center gap-2 min-w-0">
              <GitMerge className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <div className="truncate">
                <span className="font-semibold">{selectedMergeRecords.length} selected</span>
                <span className="mx-1.5 text-slate-400">·</span>
                <span className="font-semibold text-emerald-300">
                  €{computeSelectedMergeTotal(selectedMergeRecords).toFixed(2)}
                </span>
                {selectedMergeRecords.length === 1 && (
                  <span className="hidden sm:inline ml-2 text-[11px] text-slate-300">
                    Pick 1+ more from same trip
                  </span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleMergeSelected}
                disabled={selectedMergeRecords.length < 2 || isMutating}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-semibold disabled:bg-slate-700 disabled:text-slate-400 disabled:cursor-not-allowed transition-colors"
              >
                <GitMerge className="w-3 h-3" />
                {mergingSplits ? 'Merging...' : 'Merge as 1 purchase'}
              </button>
              <button
                type="button"
                onClick={() => setSelectedMergeIds([])}
                disabled={isMutating}
                aria-label="Clear split selection"
                title="Clear selection"
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-45"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

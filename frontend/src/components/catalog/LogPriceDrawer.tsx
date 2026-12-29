import React, { useEffect, useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Drawer } from '@base-ui/react/drawer';
import { AlertCircle, Check, X } from 'lucide-react';
import { api } from '../../api/client';
import { formatNormalizedUnitRate } from '../../lib/alVoloUtils';
import { invalidateAfterPriceMutation } from '../../lib/queryKeys';
import type { Product, ProductPriceSummary } from '../../types';
import { StoreCombobox } from '../common/StoreCombobox';
import { formatProductBadge } from '../workbench/productUtils';

export interface LogPriceDrawerProps {
  open: boolean;
  product: Product | null;
  summary?: ProductPriceSummary | null;
  initialStore?: { id: number; name: string } | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (product: Product, usedStore: { id: number; name: string }) => void;
}

function todayIsoDate(): string {
  return new Date().toISOString().split('T')[0];
}

function computeNormalizedPreview(
  price: number,
  quantity: number,
  product: Product
): number | null {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }
  const pkgSize =
    product.sale_mode === 'loose_weight'
      ? 1
      : product.package_size && product.package_size > 0
        ? product.package_size
        : 1;
  const totalUnits = quantity * pkgSize;
  const unit = (product.default_unit || 'pcs').toLowerCase().trim();
  if (unit === 'g' || unit === 'ml') {
    return Math.round((price / (totalUnits / 1000)) * 1000) / 1000;
  }
  return Math.round((price / totalUnits) * 1000) / 1000;
}

function unitLabelForProduct(product: Product): string {
  const unit = (product.default_unit || 'pcs').toLowerCase().trim();
  if (unit === 'g' || unit === 'kg') return '€/kg';
  if (unit === 'ml' || unit === 'l') return '€/L';
  return '€/pc';
}

export const LogPriceDrawer: React.FC<LogPriceDrawerProps> = ({
  open,
  product,
  summary = null,
  initialStore = null,
  onOpenChange,
  onSaved,
}) => {
  const queryClient = useQueryClient();
  const baseId = useId();
  const storeInputId = `${baseId}-store`;
  const paidInputId = `${baseId}-paid`;
  const regularInputId = `${baseId}-regular`;
  const qtyInputId = `${baseId}-qty`;
  const dateInputId = `${baseId}-date`;
  const discountInputId = `${baseId}-discount`;

  const [storeId, setStoreId] = useState<number | null>(null);
  const [storeName, setStoreName] = useState('');
  const [paidPrice, setPaidPrice] = useState('');
  const [regularPrice, setRegularPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [recordedDate, setRecordedDate] = useState(todayIsoDate);
  const [isDiscount, setIsDiscount] = useState(false);
  const [discountManuallyToggled, setDiscountManuallyToggled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !product) return;
    setStoreId(initialStore?.id ?? null);
    setStoreName(initialStore?.name ?? '');
    setPaidPrice('');
    setRegularPrice('');
    setQuantity('1');
    setRecordedDate(todayIsoDate());
    setIsDiscount(false);
    setDiscountManuallyToggled(false);
    setError(null);
  }, [open, product?.id, initialStore?.id, initialStore?.name]);

  const parsedPaid = parseFloat(paidPrice);
  const parsedRegular = parseFloat(regularPrice);
  const parsedQty = parseFloat(quantity);
  const effectiveDiscount = discountManuallyToggled
    ? isDiscount
    : Number.isFinite(parsedPaid) &&
      Number.isFinite(parsedRegular) &&
      parsedRegular > parsedPaid;

  const previewUnitPrice =
    product && Number.isFinite(parsedPaid) && Number.isFinite(parsedQty)
      ? computeNormalizedPreview(parsedPaid, parsedQty, product)
      : null;
  const previewRate =
    product && previewUnitPrice != null
      ? formatNormalizedUnitRate(previewUnitPrice, unitLabelForProduct(product))
      : null;

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails: Drawer.Root.ChangeEventDetails
  ) => {
    if (
      !nextOpen &&
      saving &&
      (eventDetails.reason === 'escape-key' || eventDetails.reason === 'outside-press')
    ) {
      eventDetails.cancel();
      return;
    }
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product || saving) return;
    if (!storeId) {
      setError('Select a store before saving this price.');
      return;
    }
    if (!Number.isFinite(parsedPaid) || parsedPaid <= 0) {
      setError('Enter a valid price paid greater than €0.00.');
      return;
    }
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setError('Enter a valid quantity greater than 0.');
      return;
    }

    const effectiveRegular =
      Number.isFinite(parsedRegular) && parsedRegular > 0 ? parsedRegular : parsedPaid;

    setSaving(true);
    setError(null);
    try {
      await api.prices.record({
        product_id: product.id,
        firefly_account_id: storeId,
        recorded_date: recordedDate || todayIsoDate(),
        regular_price: effectiveRegular,
        paid_price: parsedPaid,
        is_discount: effectiveDiscount || parsedPaid < effectiveRegular,
        quantity: parsedQty,
        unit: product.default_unit,
        package_size:
          product.sale_mode === 'loose_weight' ? 1 : product.package_size,
      });

      await invalidateAfterPriceMutation(queryClient, product.id);
      onSaved?.(product, { id: storeId, name: storeName });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save price');
    } finally {
      setSaving(false);
    }
  };

  const isLoose = product?.sale_mode === 'loose_weight';

  return (
    <Drawer.Root
      open={open && product !== null}
      disablePointerDismissal={saving}
      onOpenChange={handleOpenChange}
    >
      <Drawer.VirtualKeyboardProvider>
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px]" />
          <Drawer.Viewport className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4">
            <Drawer.Popup className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl bg-white border-t sm:border border-slate-200 shadow-2xl px-4 sm:px-6 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-6 max-h-[92dvh] overflow-y-auto focus:outline-none">
              {product && (
                <Drawer.Content className="space-y-4">
                  <div
                    aria-hidden="true"
                    className="mx-auto h-1.5 w-10 rounded-full bg-slate-300 sm:hidden"
                  />

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Drawer.Title className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate">
                        Log Price · {product.name}
                      </Drawer.Title>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1 text-xs text-slate-500">
                        {product.brand?.name && (
                          <span className="font-semibold text-blue-700 uppercase tracking-wide text-[11px]">
                            {product.brand.name}
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium">
                          {formatProductBadge(product)}
                        </span>
                      </div>
                    </div>

                    <Drawer.Close
                      disabled={saving}
                      aria-label="Close log price drawer"
                      className="p-2 min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-40 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                    >
                      <X className="w-5 h-5" aria-hidden="true" />
                    </Drawer.Close>
                  </div>

                  {summary?.analysis && (
                    <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-600 tabular-nums">
                        Low <strong className="text-emerald-700">€{summary.analysis.all_time_low.toFixed(2)}</strong>
                        {' · '}
                        Med <strong className="text-slate-900">€{summary.analysis.baseline_regular_price.toFixed(2)}</strong>
                      </span>
                      {previewRate && (
                        <span className="font-semibold text-blue-700 tabular-nums">
                          {previewRate}
                        </span>
                      )}
                    </div>
                  )}

                  {!summary?.analysis && previewRate && (
                    <div className="px-3 py-2 rounded-xl bg-blue-50/70 border border-blue-200/70 text-xs text-blue-900 flex items-center justify-between">
                      <span>Estimated unit rate</span>
                      <strong className="tabular-nums">{previewRate}</strong>
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{error}</span>
                    </div>
                  )}

                  <form onSubmit={handleSubmit} className="space-y-3.5">
                    <div>
                      <label htmlFor={storeInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                        Store / Location
                      </label>
                      <StoreCombobox
                        id={storeInputId}
                        required
                        disabled={saving}
                        value={storeId}
                        accountNameHint={storeName}
                        onChange={(id, name) => {
                          setStoreId(id);
                          setStoreName(name);
                        }}
                        placeholder="Search store / expense account..."
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor={paidInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                          Price Paid (€)
                        </label>
                        <input
                          id={paidInputId}
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0.01"
                          required
                          disabled={saving}
                          value={paidPrice}
                          onChange={(e) => setPaidPrice(e.target.value)}
                          placeholder="0.99"
                          className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold tabular-nums"
                        />
                      </div>

                      <div>
                        <label htmlFor={regularInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                          Regular Shelf Price (€)
                        </label>
                        <input
                          id={regularInputId}
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0.01"
                          disabled={saving}
                          value={regularPrice}
                          onChange={(e) => setRegularPrice(e.target.value)}
                          placeholder="Same as paid"
                          className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor={qtyInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                          {isLoose ? `Weight (${product.default_unit})` : 'Quantity (packs)'}
                        </label>
                        <input
                          id={qtyInputId}
                          type="number"
                          inputMode={isLoose ? 'decimal' : 'numeric'}
                          step={isLoose ? 'any' : '1'}
                          min={isLoose ? '0.001' : '1'}
                          required
                          disabled={saving}
                          value={quantity}
                          onChange={(e) => setQuantity(e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                        />
                      </div>

                      <div>
                        <label htmlFor={dateInputId} className="block text-xs font-semibold text-slate-700 mb-1">
                          Recorded Date
                        </label>
                        <input
                          id={dateInputId}
                          type="date"
                          required
                          disabled={saving}
                          value={recordedDate}
                          onChange={(e) => setRecordedDate(e.target.value)}
                          className="w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <label
                      htmlFor={discountInputId}
                      className="flex items-center gap-2.5 min-h-[44px] px-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer"
                    >
                      <input
                        id={discountInputId}
                        type="checkbox"
                        disabled={saving}
                        checked={effectiveDiscount}
                        onChange={(e) => {
                          setDiscountManuallyToggled(true);
                          setIsDiscount(e.target.checked);
                        }}
                        className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                      />
                      <span className="text-xs font-medium text-slate-700">
                        Bought on Discount / Special Offer
                      </span>
                    </label>

                    <div className="pt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => onOpenChange(false)}
                        className="min-h-[44px] px-4 py-2 border border-slate-300 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={saving}
                        className="min-h-[44px] px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Check className="w-4 h-4" aria-hidden="true" />
                        {saving ? 'Saving...' : 'Save Price'}
                      </button>
                    </div>
                  </form>
                </Drawer.Content>
              )}
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.VirtualKeyboardProvider>
    </Drawer.Root>
  );
};

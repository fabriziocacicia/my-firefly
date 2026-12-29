import React, { Suspense, lazy, useMemo, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  DollarSign,
  Flame,
  History,
  Receipt,
  Search,
  Sparkles,
  Tag,
  ThumbsUp,
  Ticket,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';
import { LogPriceDrawer } from '../components/catalog/LogPriceDrawer';
import { MealVoucherSplitterCard } from '../components/workflows/MealVoucherSplitterCard';
import { formatProductBadge } from '../components/workbench/productUtils';
import {
  filterAndRankAlVoloProducts,
  formatNormalizedUnitRate,
} from '../lib/alVoloUtils';
import {
  invalidateAfterAssetOrSubscriptionMutation,
  invalidateAfterPriceMutation,
  queryKeys,
} from '../lib/queryKeys';
import type { DealAnalysis, Product, ProductPriceSummary } from '../types';

const LazyPriceHistoryModal = lazy(() =>
  import('../components/catalog/PriceHistoryModal').then((mod) => ({
    default: mod.PriceHistoryModal,
  }))
);

const INITIAL_VISIBLE_LIMIT = 12;

export interface AlVoloPageProps {
  onNavigate?: (path: '/catalog/items' | '/workflows' | '/workbench') => void;
}

function renderDealBadge(analysis: DealAnalysis | null | undefined): React.ReactNode {
  if (!analysis) return null;
  switch (analysis.deal_rating) {
    case 'ALL_TIME_LOW':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 shrink-0">
          <Flame className="w-3 h-3" aria-hidden="true" />
          All-Time Low
        </span>
      );
    case 'GREAT_DEAL':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 shrink-0">
          <ThumbsUp className="w-3 h-3" aria-hidden="true" />
          Great Deal
          {analysis.discount_pct > 0 ? ` -${analysis.discount_pct}%` : ''}
        </span>
      );
    case 'GOOD_DEAL':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-800 shrink-0">
          Good Deal
          {analysis.discount_pct > 0 ? ` -${analysis.discount_pct}%` : ''}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600 shrink-0">
          Regular
        </span>
      );
  }
}

export const AlVoloPage: React.FC<AlVoloPageProps> = ({ onNavigate }) => {
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState('');
  const [dealsOnly, setDealsOnly] = useState(false);
  const [showAllItems, setShowAllItems] = useState(false);
  const [voucherPinnedOpen, setVoucherPinnedOpen] = useState(false);
  const [logPriceProduct, setLogPriceProduct] = useState<Product | null>(null);
  const [historyProduct, setHistoryProduct] = useState<Product | null>(null);
  const [lastUsedStore, setLastUsedStore] = useState<{ id: number; name: string } | null>(
    null
  );

  const [productsQuery, summariesQuery, assetsQuery] = useQueries({
    queries: [
      {
        queryKey: queryKeys.products.list(),
        queryFn: ({ signal }) => api.products.list(undefined, { signal }),
      },
      {
        queryKey: queryKeys.prices.summaries,
        queryFn: ({ signal }) => api.prices.getSummaries({ signal }),
      },
      {
        queryKey: queryKeys.assetAccounts.all,
        queryFn: ({ signal }) => api.firefly.getAssetAccounts({ signal }),
      },
    ],
  });

  const products = productsQuery.data ?? [];
  const assetAccounts = assetsQuery.data ?? [];

  const summariesByProductId = useMemo(() => {
    const map = new Map<number, ProductPriceSummary>();
    for (const summary of summariesQuery.data ?? []) {
      map.set(summary.product_id, summary);
    }
    return map;
  }, [summariesQuery.data]);

  const totalUsableVouchers = useMemo(
    () =>
      assetAccounts.reduce(
        (sum, acc) =>
          acc.asset_type === 'meal_voucher' && typeof acc.usable_vouchers === 'number'
            ? sum + acc.usable_vouchers
            : sum,
        0
      ),
    [assetAccounts]
  );

  const filteredProducts = useMemo(
    () => filterAndRankAlVoloProducts(products, summariesByProductId, searchQuery, dealsOnly),
    [products, summariesByProductId, searchQuery, dealsOnly]
  );

  const isFiltering = searchQuery.trim().length > 0 || dealsOnly;
  const visibleProducts =
    isFiltering || showAllItems
      ? filteredProducts
      : filteredProducts.slice(0, INITIAL_VISIBLE_LIMIT);
  const hasMoreToReveal = !isFiltering && !showAllItems && filteredProducts.length > INITIAL_VISIBLE_LIMIT;

  const showVoucherCard = searchQuery.trim() === '' || voucherPinnedOpen;

  const loadError = productsQuery.error ?? summariesQuery.error ?? null;
  const handleRetry = () => {
    if (productsQuery.isError) void productsQuery.refetch();
    if (summariesQuery.isError) void summariesQuery.refetch();
    if (assetsQuery.isError) void assetsQuery.refetch();
  };

  const shortcuts: Array<{
    title: string;
    path: '/workbench' | '/catalog/items' | '/workflows';
    icon: React.FC<{ className?: string; 'aria-hidden'?: boolean }>;
    accent: string;
  }> = [
    {
      title: 'Receipt Workbench',
      path: '/workbench',
      icon: Receipt,
      accent: 'bg-indigo-50 text-indigo-700',
    },
    {
      title: 'Full Catalog',
      path: '/catalog/items',
      icon: Tag,
      accent: 'bg-blue-50 text-blue-700',
    },
    {
      title: 'All Workflows',
      path: '/workflows',
      icon: Sparkles,
      accent: 'bg-emerald-50 text-emerald-700',
    },
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 sm:py-6 lg:py-8 space-y-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            <Zap className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Al Volo
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
              Instant price checks, deal badges, and meal-voucher splits.
            </p>
          </div>
        </div>

        <button
          type="button"
          aria-pressed={voucherPinnedOpen}
          onClick={() => setVoucherPinnedOpen((prev) => !prev)}
          className={`min-h-[40px] px-3 py-1.5 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
            voucherPinnedOpen
              ? 'bg-amber-600 text-white border-amber-700'
              : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
          }`}
        >
          <Ticket className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Buoni Pasto</span>
          {totalUsableVouchers > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none font-bold ${
                voucherPinnedOpen ? 'bg-amber-800/70 text-white' : 'bg-amber-200/80 text-amber-950'
              }`}
            >
              {totalUsableVouchers}
            </span>
          )}
        </button>
      </div>

      {/* Search & Filter */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search products"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search item, brand, tag, barcode..."
            className="w-full min-h-[48px] pl-10 pr-10 py-2.5 bg-white border border-slate-300 rounded-xl text-sm shadow-xs focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-600"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Clear product search"
              onClick={() => setSearchQuery('')}
              className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-pressed={dealsOnly}
            onClick={() => setDealsOnly((prev) => !prev)}
            className={`min-h-[36px] px-3 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 ${
              dealsOnly
                ? 'bg-emerald-600 text-white border-emerald-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            <ThumbsUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Deals only</span>
          </button>

          {!productsQuery.isPending && (
            <span className="text-xs text-slate-500 tabular-nums">
              {filteredProducts.length}{' '}
              {filteredProducts.length === 1 ? 'product' : 'products'}
            </span>
          )}
        </div>
      </div>

      {/* Load error */}
      {loadError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
            <span className="truncate">
              Failed to load prices: {loadError instanceof Error ? loadError.message : 'Unknown error'}
            </span>
          </span>
          <button
            type="button"
            onClick={handleRetry}
            className="min-h-[36px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Product list */}
      <div className="space-y-2.5">
        {productsQuery.isPending ? (
          <div role="status" aria-busy="true" className="space-y-2.5">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="h-24 rounded-xl bg-slate-200/70 animate-pulse"
              />
            ))}
          </div>
        ) : visibleProducts.length === 0 ? (
          <div
            role="status"
            className="p-6 rounded-xl bg-white border border-slate-200 text-center space-y-2"
          >
            <p className="text-sm font-medium text-slate-700">
              {products.length === 0
                ? 'No catalog products yet.'
                : dealsOnly
                  ? 'No matching products are currently on deal.'
                  : `No products match "${searchQuery.trim()}".`}
            </p>
            {(searchQuery || dealsOnly) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setDealsOnly(false);
                }}
                className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <>
            {visibleProducts.map((product) => {
              const summary = summariesByProductId.get(product.id);
              const unitRate = summary
                ? formatNormalizedUnitRate(
                    summary.latest_normalized_unit_price,
                    summary.normalized_unit_label
                  )
                : null;

              return (
                <article
                  key={product.id}
                  className="bg-white rounded-xl border border-slate-200 p-3.5 sm:p-4 shadow-xs space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                          {product.brand?.name || 'Generic'}
                        </span>
                        {product.firefly_category_name && (
                          <span className="text-[10px] font-semibold bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">
                            {product.firefly_category_name}
                          </span>
                        )}
                      </div>
                      <h2 className="text-sm sm:text-base font-semibold text-slate-900 leading-snug">
                        {product.name}
                      </h2>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>{formatProductBadge(product)}</span>
                        {summary?.latest_recorded_date && (
                          <span className="tabular-nums">· {summary.latest_recorded_date}</span>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0 space-y-1">
                      {summary && summary.latest_paid_price != null ? (
                        <>
                          <div className="text-base sm:text-lg font-bold text-slate-900 tabular-nums leading-tight">
                            €{summary.latest_paid_price.toFixed(2)}
                          </div>
                          {unitRate && (
                            <div className="text-xs font-medium text-slate-600 tabular-nums">
                              {unitRate}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="text-xs font-medium text-slate-400">
                          No price yet
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {renderDealBadge(summary?.analysis)}
                      {summary?.analysis && (
                        <span className="text-slate-500 tabular-nums">
                          Low €{summary.analysis.all_time_low.toFixed(2)} · Med €
                          {summary.analysis.baseline_regular_price.toFixed(2)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setHistoryProduct(product)}
                        className="min-h-[44px] px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" aria-hidden="true" />
                        History
                      </button>
                      <button
                        type="button"
                        onClick={() => setLogPriceProduct(product)}
                        className="min-h-[44px] px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200/80 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 inline-flex items-center gap-1"
                      >
                        <DollarSign className="w-3.5 h-3.5" aria-hidden="true" />
                        + Log Price
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}

            {hasMoreToReveal && (
              <button
                type="button"
                onClick={() => setShowAllItems(true)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition tabular-nums"
              >
                Show all ({filteredProducts.length})
              </button>
            )}
          </>
        )}
      </div>

      {/* Meal Voucher Helper (no monthly subscriptions here) */}
      {showVoucherCard && (
        <MealVoucherSplitterCard
          assetAccounts={assetAccounts}
          assetAccountsLoading={assetsQuery.isPending}
          onMutation={() => invalidateAfterAssetOrSubscriptionMutation(queryClient)}
          compact
        />
      )}

      {/* Quick navigation strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
        {shortcuts.map(({ title, path, icon: Icon, accent }) => (
          <button
            key={path}
            type="button"
            onClick={() => onNavigate?.(path)}
            className="w-full min-h-[48px] text-left bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-xs hover:border-blue-300 hover:bg-slate-50 transition motion-reduce:transition-none flex items-center justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <span
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${accent}`}
              >
                <Icon className="w-4 h-4" aria-hidden />
              </span>
              <span className="text-xs font-semibold text-slate-900 truncate">
                {title}
              </span>
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
          </button>
        ))}
      </div>

      <LogPriceDrawer
        open={logPriceProduct !== null}
        product={logPriceProduct}
        summary={
          logPriceProduct ? summariesByProductId.get(logPriceProduct.id) ?? null : null
        }
        initialStore={lastUsedStore}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setLogPriceProduct(null);
          }
        }}
        onSaved={(_product, usedStore) => {
          setLastUsedStore(usedStore);
        }}
      />

      {historyProduct && (
        <Suspense
          fallback={
            <div
              role="status"
              aria-busy="true"
              className="fixed inset-0 z-50 bg-slate-900/30 flex items-center justify-center p-4"
            >
              <div className="bg-white rounded-xl px-4 py-3 text-xs font-medium text-slate-700 shadow-lg">
                Loading price history...
              </div>
            </div>
          }
        >
          <LazyPriceHistoryModal
            isOpen
            product={historyProduct}
            onClose={() => setHistoryProduct(null)}
            onDataChanged={async () => {
              await invalidateAfterPriceMutation(queryClient, historyProduct.id);
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

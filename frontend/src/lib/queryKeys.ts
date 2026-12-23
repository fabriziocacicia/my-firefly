import type { QueryClient } from '@tanstack/react-query';

export const queryKeys = {
  environment: {
    all: ['environment'] as const,
  },
  fireflyStatus: {
    all: ['fireflyStatus'] as const,
  },
  assetAccounts: {
    all: ['assetAccounts'] as const,
  },
  expenseAccounts: {
    all: ['expenseAccounts'] as const,
  },
  revenueAccounts: {
    all: ['revenueAccounts'] as const,
  },
  liabilityAccounts: {
    all: ['liabilityAccounts'] as const,
  },
  companies: {
    all: ['companies'] as const,
  },
  categories: {
    all: ['categories'] as const,
  },
  people: {
    all: ['people'] as const,
  },
  refundMappings: {
    all: ['refundMappings'] as const,
  },
  refundReviews: {
    all: ['refundReviews'] as const,
  },
  products: {
    all: ['products'] as const,
    list: (filters?: {
      search?: string;
      brand_id?: number;
      tag_id?: number;
      firefly_category_name?: string;
    }) => ['products', 'list', filters ?? {}] as const,
  },
  brands: {
    all: ['brands'] as const,
  },
  tags: {
    all: ['tags'] as const,
    list: (group?: string) => ['tags', 'list', group ?? 'all'] as const,
  },
  implications: {
    all: ['implications'] as const,
  },
  backlog: {
    all: ['backlog'] as const,
  },
  syncStatus: {
    all: ['syncStatus'] as const,
  },
  syncJobs: {
    all: ['syncJobs'] as const,
  },
  prices: {
    summaries: ['prices', 'summaries'] as const,
    historyAll: ['prices', 'history'] as const,
    history: (productId: number) => ['prices', 'history', productId] as const,
  },
  analytics: {
    tagAnalytics: ['analytics', 'tags'] as const,
  },
  receipts: {
    all: ['receipts'] as const,
  },
  sharedSubscriptions: {
    all: ['sharedSubscriptions'] as const,
  },
  musicOrders: {
    all: ['musicOrders'] as const,
  },
} as const;

async function refreshAssetAccounts(queryClient: QueryClient): Promise<void> {
  const filters = { queryKey: queryKeys.assetAccounts.all };
  // Invalidation alone reuses an in-flight first read when the cache is empty.
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
}

export function invalidateAfterReceiptMutation(
  queryClient: QueryClient,
  productIds: number[] = []
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.receipts.all }),
    refreshAssetAccounts(queryClient),
    queryClient.invalidateQueries({ queryKey: queryKeys.prices.summaries }),
    ...productIds.map((id) =>
      queryClient.invalidateQueries({ queryKey: queryKeys.prices.history(id) })
    ),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.analytics.tagAnalytics }),
  ]);
}

export function invalidateAfterPriceMutation(
  queryClient: QueryClient,
  productId?: number
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.prices.summaries }),
    productId !== undefined
      ? queryClient.invalidateQueries({ queryKey: queryKeys.prices.history(productId) })
      : queryClient.invalidateQueries({ queryKey: queryKeys.prices.historyAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.analytics.tagAnalytics }),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
  ]);
}

export function invalidateAfterProductMutation(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.products.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.prices.summaries }),
    queryClient.invalidateQueries({ queryKey: queryKeys.tags.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
  ]);
}

export function invalidateAfterTagMutation(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.tags.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.implications.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.products.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.analytics.tagAnalytics }),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
  ]);
}

export function invalidateAfterBacklogMutation(
  queryClient: QueryClient,
  productId?: number
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.syncStatus.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.prices.summaries }),
    productId !== undefined
      ? queryClient.invalidateQueries({ queryKey: queryKeys.prices.history(productId) })
      : queryClient.invalidateQueries({ queryKey: queryKeys.prices.historyAll }),
    queryClient.invalidateQueries({ queryKey: queryKeys.analytics.tagAnalytics }),
    queryClient.invalidateQueries({ queryKey: queryKeys.refundReviews.all }),
  ]);
}

export function invalidateAfterAssetOrSubscriptionMutation(
  queryClient: QueryClient
): Promise<void[]> {
  return Promise.all([
    refreshAssetAccounts(queryClient),
    queryClient.invalidateQueries({ queryKey: queryKeys.sharedSubscriptions.all }),
  ]);
}

export function invalidateAfterAccountMutation(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.expenseAccounts.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.companies.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.categories.all }),
    refreshAssetAccounts(queryClient),
    queryClient.invalidateQueries({ queryKey: queryKeys.revenueAccounts.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.people.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.liabilityAccounts.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.refundMappings.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
  ]);
}

export function invalidateAfterSyncJobCompletion(queryClient: QueryClient): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.products.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.backlog.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.syncStatus.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.prices.summaries }),
    queryClient.invalidateQueries({ queryKey: queryKeys.analytics.tagAnalytics }),
    queryClient.invalidateQueries({ queryKey: queryKeys.syncJobs.all }),
  ]);
}

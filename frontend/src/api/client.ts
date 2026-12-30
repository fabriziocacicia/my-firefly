import {
  Company, Product, Brand, Tag, TagImplication, TagSyncResponse, FireflyCategoryBrief,
  ImplicationImpactAction, ImplicationImpactResponse, BatchPropagateResponse,
  PriceRecord, SaleMode, FireflySyncStatus, SyncTransactionsResponse,
  AliasScope, AttentionQueueResponse, BacklogResponse, BacklogSplitsResponse,
  BacklogStatusFilter, FireflySyncJob, TagAnalyticsResponse,
  FireflyExpenseAccount, FireflyExpenseAccountBrief, FireflyAssetAccount, FireflyRevenueAccount,
  FireflyLiabilityAccount, RefundAccountMapping, RefundProposal, RefundReviewPage, PartialRefundAnswer,
  AccountMetadata, AccountMetadataUpdate, AssetAccountMetadataUpdate,
  VoucherRechargeRequest, VoucherRechargeResponse,
  ProductPriceHistoryResponse, ProductPriceSummary, MealVoucherSplitResponse,
  ReceiptCreatePayload, ReceiptRecord, ReceiptAttachment,
  MusicStoreInfo, MusicOrderParseResponse, MusicOrderCreateRequest, MusicOrderRead,
  MusicOrderUpdateRequest, MusicOrderSyncResponse,
  Person, PersonCreatePayload, PersonUpdatePayload, PersonAccountLinkCreate, PersonSuggestion,
  FireflyBillBrief, FireflyTagBrief, SharedSubscription, SharedSubscriptionConfigUpdate,
  SubscriptionPreviewRequest, SubscriptionPreviewResponse,
  SubscriptionExecuteRequest, SubscriptionExecuteResponse,
  EnvironmentStatus
} from '../types';

const BASE_URL = '/api/v1';

export const READ_TIMEOUT_MS = 10_000;

export class SessionExpiredError extends Error {
  constructor(message: string = 'Session expired. Please sign in again.') {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

let sessionExpired = false;
const sessionExpiredListeners = new Set<() => void>();

export function isSessionExpired(): boolean {
  return sessionExpired;
}

export function notifySessionExpired(): void {
  if (sessionExpired) return;
  sessionExpired = true;
  for (const listener of sessionExpiredListeners) {
    listener();
  }
}

export function subscribeSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export function resetSessionExpiredForTests(): void {
  sessionExpired = false;
  sessionExpiredListeners.clear();
}

function buildRequestSignal(method: string, callerSignal?: AbortSignal | null): AbortSignal | undefined {
  if (method !== 'GET') {
    return callerSignal ?? undefined;
  }
  if (typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return callerSignal ?? undefined;
  }
  const timeoutSignal = AbortSignal.timeout(READ_TIMEOUT_MS);
  if (!callerSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  return callerSignal;
}

export async function fetchAttachmentBlob(
  receiptId: number,
  attachmentId: number,
  signal?: AbortSignal
): Promise<Blob> {
  const res = await fetch(`${BASE_URL}/receipts/${receiptId}/attachments/${attachmentId}`, {
    method: 'GET',
    redirect: 'manual',
    signal: buildRequestSignal('GET', signal),
  });

  if (
    res.type === 'opaqueredirect' ||
    res.status === 401 ||
    (res.status >= 300 && res.status < 400)
  ) {
    notifySessionExpired();
    throw new SessionExpiredError('Session expired. Please sign in again.');
  }

  if (!res.ok) {
    throw new Error(`HTTP Error ${res.status}`);
  }

  return res.blob();
}

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const method = (options?.method ?? 'GET').toUpperCase();
  const isFormData = typeof FormData !== 'undefined' && options?.body instanceof FormData;
  const defaultHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
  };

  const res = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      ...defaultHeaders,
      ...(options?.headers as Record<string, string> | undefined),
    },
    signal: buildRequestSignal(method, options?.signal),
  });

  // Authelia responds to expired JSON requests (Accept: application/json) with same-origin 401 text/html.
  // Check 401 before parsing JSON; do not blanket-match 403 (used by DEV FIREFLY_READ_ONLY JSON errors).
  if (res.status === 401) {
    notifySessionExpired();
    throw new SessionExpiredError('Session expired. Please sign in again.');
  }

  if (!res.ok) {
    const errorBody = await res.json().catch(() => ({ detail: res.statusText }));
    let message = `HTTP Error ${res.status}`;
    if (typeof errorBody === 'string') {
      message = errorBody;
    } else if (typeof errorBody?.detail === 'string') {
      message = errorBody.detail;
    } else if (Array.isArray(errorBody?.detail)) {
      message = errorBody.detail
        .map((e: unknown) => {
          if (!e) return '';
          if (typeof e === 'string') return e;
          if (typeof e === 'object') {
            const obj = e as Record<string, unknown>;
            if (typeof obj.msg === 'string') return obj.msg;
            if (typeof obj.detail === 'string') return obj.detail;
          }
          return JSON.stringify(e);
        })
        .filter(Boolean)
        .join(', ');
    } else if (typeof errorBody?.message === 'string') {
      message = errorBody.message;
    } else if (typeof errorBody?.error === 'string') {
      message = errorBody.error;
    } else if (errorBody && typeof errorBody === 'object') {
      try {
        message = JSON.stringify(errorBody);
      } catch {
        message = `HTTP Error ${res.status}`;
      }
    }
    throw new Error(message || `HTTP Error ${res.status}`);
  }

  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return null as unknown as T;
  }

  return res.json();
}

export const api = {
  environment: {
    getStatus: () => request<EnvironmentStatus>('/environment'),
    setFireflyWrites: (enabled: boolean) =>
      request<EnvironmentStatus>('/environment/firefly-writes', {
        method: 'PUT',
        body: JSON.stringify({ enabled }),
      }),
  },

  firefly: {
    getStatus: () => request<{ connected: boolean; version?: string; error?: string; url: string }>('/firefly/status'),
    getExpenseAccounts: () => request<FireflyExpenseAccount[]>('/firefly/expense-accounts'),
    listExpenseAccounts: () => request<FireflyExpenseAccount[]>('/firefly/expense-accounts'),
    searchExpenseAccounts: (query: string, limit: number = 10, signal?: AbortSignal) =>
      request<FireflyExpenseAccountBrief[]>(
        `/firefly/expense-accounts/search?query=${encodeURIComponent(query)}&limit=${limit}`,
        { signal }
      ),
    getExpenseAccount: (id: number) =>
      request<FireflyExpenseAccount>(`/firefly/expense-accounts/${id}`),
    getAssetAccounts: (options?: { signal?: AbortSignal }) =>
      request<FireflyAssetAccount[]>('/firefly/asset-accounts', { signal: options?.signal }),
    getRevenueAccounts: (includeInactive: boolean = false) =>
      request<FireflyRevenueAccount[]>(
        includeInactive ? '/firefly/revenue-accounts?include_inactive=true' : '/firefly/revenue-accounts'
      ),
    getLiabilityAccounts: () => request<FireflyLiabilityAccount[]>('/firefly/liability-accounts'),
    getCategories: () => request<FireflyCategoryBrief[]>('/firefly/categories'),
    getTags: () => request<FireflyTagBrief[]>('/firefly/tags'),
    getBills: (includeInactive: boolean = false) =>
      request<FireflyBillBrief[]>(
        includeInactive ? '/firefly/bills?include_inactive=true' : '/firefly/bills'
      ),
  },

  assetAccounts: {
    updateMetadata: (accountId: number, data: AssetAccountMetadataUpdate) =>
      request<any>(`/asset-accounts/${accountId}/metadata`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    recharge: (accountId: number, data: VoucherRechargeRequest) =>
      request<VoucherRechargeResponse>(`/asset-accounts/${accountId}/recharge`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },

  companies: {
    list: () => request<Company[]>('/companies/'),
    create: (data: { name: string; business_types?: string[]; notes?: string; default_category?: string }) =>
      request<Company>('/companies/', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: number, data: Partial<Company>) =>
      request<Company>(`/companies/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    delete: (id: number) =>
      request<void>(`/companies/${id}`, { method: 'DELETE' }),
    assignAccountCompany: (
      accountId: number,
      payload: { company_id?: number | null; company_name?: string | null }
    ) =>
      request<any>(`/companies/accounts/${accountId}/company`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
  },

  accounts: {
    getMetadata: (accountId: number) =>
      request<AccountMetadata>(`/accounts/${accountId}/metadata`),
    updateMetadata: (accountId: number, data: AccountMetadataUpdate) =>
      request<AccountMetadata>(`/accounts/${accountId}/metadata`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
  },

  refundMappings: {
    list: () => request<RefundAccountMapping[]>('/accounts/refund-mappings'),
    proposals: () => request<RefundProposal[]>('/accounts/refund-mappings/proposals'),
    create: (liabilityId: number, storeId: number) =>
      request<RefundAccountMapping>('/accounts/refund-mappings', {
        method: 'POST', body: JSON.stringify({ liability_account_id: liabilityId, store_account_id: storeId }),
      }),
    update: (liabilityId: number, storeId: number) =>
      request<RefundAccountMapping>(`/accounts/refund-mappings/${liabilityId}`, {
        method: 'PUT', body: JSON.stringify({ store_account_id: storeId }),
      }),
    remove: (liabilityId: number) =>
      request<void>(`/accounts/refund-mappings/${liabilityId}`, { method: 'DELETE' }),
    retryHistory: (liabilityId: number) =>
      request<RefundAccountMapping>(`/accounts/refund-mappings/${liabilityId}/history`, { method: 'POST' }),
  },

  categories: {
    list: () => request<string[]>('/categories'),
  },

  tags: {
    list: (group?: string) => request<Tag[]>(group ? `/tags/?group=${group}` : '/tags/'),
    create: (data: { name: string; group?: string; color?: string }) =>
      request<Tag>('/tags/', { method: 'POST', body: JSON.stringify(data) }),
    syncFirefly: () =>
      request<TagSyncResponse>('/tags/sync-firefly', { method: 'POST' }),
    listImplications: () => request<TagImplication[]>('/tags/implications'),
    previewImplicationImpact: (
      action: ImplicationImpactAction,
      child_tag_id: number,
      parent_tag_id: number
    ) => {
      const searchParams = new URLSearchParams({
        action,
        child_tag_id: String(child_tag_id),
        parent_tag_id: String(parent_tag_id),
      });
      return request<ImplicationImpactResponse>(
        `/tags/implications/impact?${searchParams.toString()}`
      );
    },
    createImplication: (child_tag_id: number, parent_tag_id: number) =>
      request<TagImplication>('/tags/implications', {
        method: 'POST',
        body: JSON.stringify({ child_tag_id, parent_tag_id }),
      }),
    deleteImplication: (child_tag_id: number, parent_tag_id: number) =>
      request<void>(`/tags/implications/${child_tag_id}/${parent_tag_id}`, {
        method: 'DELETE',
      }),
  },

  products: {
    list: (
      params?: {
        search?: string;
        brand_id?: number;
        tag_id?: number;
        firefly_category_name?: string;
      },
      options?: { signal?: AbortSignal }
    ) => {
      const searchParams = new URLSearchParams();
      if (params?.search) searchParams.append('search', params.search);
      if (params?.brand_id) searchParams.append('brand_id', params.brand_id.toString());
      if (params?.tag_id) searchParams.append('tag_id', params.tag_id.toString());
      if (params?.firefly_category_name) {
        searchParams.append('firefly_category_name', params.firefly_category_name);
      }
      return request<Product[]>(`/products/?${searchParams.toString()}`, {
        signal: options?.signal,
      });
    },
    get: (id: number) => request<Product>(`/products/${id}`),
    create: (data: {
      name: string;
      brand_id?: number;
      barcode?: string;
      sale_mode?: SaleMode;
      pack_count?: number;
      unit_size?: number;
      default_unit: string;
      package_size?: number;
      firefly_category_id?: number | null;
      firefly_category_name?: string | null;
      tag_ids: number[];
      notes?: string;
    }) => request<Product>('/products/', { method: 'POST', body: JSON.stringify(data) }),
    update: (
      id: number,
      data: {
        name?: string;
        brand_id?: number | null;
        barcode?: string | null;
        sale_mode?: SaleMode;
        pack_count?: number;
        unit_size?: number;
        default_unit?: string;
        package_size?: number;
        firefly_category_id?: number | null;
        firefly_category_name?: string | null;
        tag_ids?: number[];
        notes?: string | null;
      }
    ) => request<Product>(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    propagateFirefly: (id: number) =>
      request<FireflySyncJob>(`/products/${id}/propagate-firefly`, {
        method: 'POST',
      }),
    propagateFireflyBatch: (product_ids: number[]) =>
      request<BatchPropagateResponse>('/products/propagate-firefly-batch', {
        method: 'POST',
        body: JSON.stringify({ product_ids }),
      }),
    delete: (id: number) => request<void>(`/products/${id}`, { method: 'DELETE' }),
    listBrands: () => request<Brand[]>('/products/brands'),
    createBrand: (data: { name: string; is_private_label?: boolean }) =>
      request<Brand>('/products/brands', { method: 'POST', body: JSON.stringify(data) }),
  },

  fireflySync: {
    getStatus: () => request<FireflySyncStatus>('/firefly-sync/status'),
    syncTransactions: (mode: 'incremental' | 'full' = 'incremental') =>
      request<SyncTransactionsResponse>(`/firefly-sync/transactions?mode=${mode}`, {
        method: 'POST',
      }),
    getBacklog: (
      params?: {
        status?: Exclude<BacklogStatusFilter, 'needs_attention'>;
        category?: string | null;
        search?: string;
        company_id?: number | null;
        account_id?: number | null;
      },
      options?: { signal?: AbortSignal }
    ) => {
      const searchParams = new URLSearchParams();
      if (params?.status) {
        searchParams.append('status', params.status);
      }
      if (params?.category !== undefined && params.category !== null) {
        searchParams.append('category', params.category);
      }
      if (params?.search) {
        searchParams.append('search', params.search);
      }
      if (params?.company_id !== undefined && params.company_id !== null) {
        searchParams.append('company_id', String(params.company_id));
      }
      if (params?.account_id !== undefined && params.account_id !== null) {
        searchParams.append('account_id', String(params.account_id));
      }
      const qs = searchParams.toString();
      return request<BacklogResponse>(
        qs ? `/firefly-sync/backlog?${qs}` : '/firefly-sync/backlog',
        { signal: options?.signal }
      );
    },
    getRefundReviews: (limit: number, offset: number, signal?: AbortSignal) =>
      request<RefundReviewPage>(`/firefly-sync/backlog/refund-reviews?limit=${limit}&offset=${offset}`, { signal }),
    selectRefundLine: (journalId: number, receiptItemId: number) =>
      request<void>(`/firefly-sync/backlog/refund-reviews/${journalId}`, {
        method: 'PUT',
        body: JSON.stringify({ receipt_item_id: receiptItemId }),
      }),
    answerPartialRefund: (journalId: number, answer: PartialRefundAnswer) =>
      request<void>(`/firefly-sync/backlog/refund-reviews/${journalId}/partial-refund`, {
        method: 'PUT',
        body: JSON.stringify(answer),
      }),
    confirmPartialReturn: (receiptItemId: number, journalIds: number[]) =>
      request<void>(`/firefly-sync/backlog/refund-reviews/lines/${receiptItemId}/partial-return`, {
        method: 'PUT',
        body: JSON.stringify({ journal_ids: journalIds }),
      }),
    deleteOrphanPrices: (priceRecordIds: number[]) =>
      request<void>('/firefly-sync/backlog/orphan-prices/delete', {
        method: 'POST',
        body: JSON.stringify({ price_record_ids: priceRecordIds }),
      }),
    getAttentionQueue: (
      params?: {
        company_id?: number | null;
        account_id?: number | null;
        category?: string | null;
        search?: string;
        verification_status?: 'missing' | 'needs_review';
      },
      options?: { signal?: AbortSignal }
    ) => {
      const searchParams = new URLSearchParams();
      if (params?.company_id !== undefined && params.company_id !== null) {
        searchParams.append('company_id', String(params.company_id));
      }
      if (params?.account_id !== undefined && params.account_id !== null) {
        searchParams.append('account_id', String(params.account_id));
      }
      if (params?.category !== undefined && params.category !== null) {
        searchParams.append('category', params.category);
      }
      if (params?.search) {
        searchParams.append('search', params.search);
      }
      if (params?.verification_status) {
        searchParams.append('verification_status', params.verification_status);
      }
      const qs = searchParams.toString();
      return request<AttentionQueueResponse>(
        qs ? `/firefly-sync/backlog/attention?${qs}` : '/firefly-sync/backlog/attention',
        { signal: options?.signal }
      );
    },
    getBacklogSplits: (
      params: {
        normalized_description: string;
        category_name?: string | null;
        status: 'unassociated' | 'linked' | 'ignored';
        linked_product_id?: number | null;
        company_id?: number | null;
        account_id?: number | null;
      },
      options?: { signal?: AbortSignal }
    ) => {
      const searchParams = new URLSearchParams();
      searchParams.append('normalized_description', params.normalized_description);
      searchParams.append(
        'category_name',
        params.category_name ? params.category_name : '__uncategorized__'
      );
      searchParams.append('status', params.status);
      if (params.linked_product_id !== undefined && params.linked_product_id !== null) {
        searchParams.append('linked_product_id', String(params.linked_product_id));
      }
      if (params.company_id !== undefined && params.company_id !== null) {
        searchParams.append('company_id', String(params.company_id));
      }
      if (params.account_id !== undefined && params.account_id !== null) {
        searchParams.append('account_id', String(params.account_id));
      }
      return request<BacklogSplitsResponse>(
        `/firefly-sync/backlog/splits?${searchParams.toString()}`,
        { signal: options?.signal }
      );
    },
    linkBacklog: (
      product_id: number,
      transaction_journal_ids: number[],
      alias_scope: AliasScope = 'auto'
    ) =>
      request<FireflySyncJob>('/firefly-sync/backlog/link', {
        method: 'POST',
        body: JSON.stringify({ product_id, transaction_journal_ids, alias_scope }),
      }),
    listJobs: (includeDismissed: boolean = false, limit: number = 20) =>
      request<FireflySyncJob[]>(
        `/firefly-sync/jobs?include_dismissed=${includeDismissed ? 'true' : 'false'}&limit=${limit}`
      ),
    getJob: (jobId: number) => request<FireflySyncJob>(`/firefly-sync/jobs/${jobId}`),
    dismissJob: (jobId: number) =>
      request<FireflySyncJob>(`/firefly-sync/jobs/${jobId}/dismiss`, {
        method: 'POST',
      }),
    dismissAllJobs: () =>
      request<{ dismissed_count: number }>('/firefly-sync/jobs/dismiss-all', {
        method: 'POST',
      }),
    jobsStreamUrl: `${BASE_URL}/firefly-sync/jobs/stream`,
    ignoreBacklog: (transaction_journal_ids: number[], ignored: boolean = true) =>
      request<{ updated_count: number; ignored: boolean }>('/firefly-sync/backlog/ignore', {
        method: 'POST',
        body: JSON.stringify({ transaction_journal_ids, ignored }),
      }),
    unlinkBacklog: (transaction_journal_ids: number[]) =>
      request<{ updated_count: number }>('/firefly-sync/backlog/unlink', {
        method: 'POST',
        body: JSON.stringify({ transaction_journal_ids }),
      }),
  },

  analytics: {
    getTagAnalytics: (params?: {
      tag_ids?: number[];
      category_name?: string;
      start_date?: string;
      end_date?: string;
    }) => {
      const searchParams = new URLSearchParams();
      for (const tid of params?.tag_ids || []) {
        searchParams.append('tag_ids', String(tid));
      }
      if (params?.category_name) {
        searchParams.append('category_name', params.category_name);
      }
      if (params?.start_date) {
        searchParams.append('start_date', params.start_date);
      }
      if (params?.end_date) {
        searchParams.append('end_date', params.end_date);
      }
      const qs = searchParams.toString();
      return request<TagAnalyticsResponse>(qs ? `/analytics/tags?${qs}` : '/analytics/tags');
    },
  },

  prices: {
    getSummaries: (options?: { signal?: AbortSignal }) =>
      request<ProductPriceSummary[]>('/prices/summary', { signal: options?.signal }),
    record: (data: {
      product_id: number;
      firefly_account_id: number;
      recorded_date: string;
      regular_price: number;
      paid_price: number;
      is_discount: boolean;
      discount_type?: string;
      discount_note?: string;
      quantity: number;
      unit: string;
      package_size?: number;
      normalized_regular_price?: number;
      notes?: string;
    }) => request<PriceRecord>('/prices/', { method: 'POST', body: JSON.stringify(data) }),
    getHistory: (productId: number) =>
      request<ProductPriceHistoryResponse>(`/prices/history/${productId}`),
    update: (
      priceRecordId: number,
      data: {
        quantity?: number;
        unit?: string;
        is_discount?: boolean;
        regular_price?: number;
        notes?: string | null;
        confirm_verified?: boolean;
      }
    ) =>
      request<PriceRecord>(`/prices/${priceRecordId}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    merge: (productId: number, priceRecordIds: number[]) =>
      request<PriceRecord>('/prices/merge', {
        method: 'POST',
        body: JSON.stringify({
          product_id: productId,
          price_record_ids: priceRecordIds,
        }),
      }),
    unmerge: (mergeGroupId: number) =>
      request<void>(`/prices/merge/${mergeGroupId}`, {
        method: 'DELETE',
      }),
  },

  receipts: {
    create: (payload: ReceiptCreatePayload) =>
      request<ReceiptRecord>('/receipts/', { method: 'POST', body: JSON.stringify(payload) }),
    uploadAttachment: (receiptId: number, file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      return request<ReceiptAttachment>(`/receipts/${receiptId}/attachments`, {
        method: 'POST',
        body: formData,
      });
    },
    getAttachmentUrl: (receiptId: number, attachmentId: number) =>
      `${BASE_URL}/receipts/${receiptId}/attachments/${attachmentId}`,
    list: (limit = 50, offset = 0) =>
      request<ReceiptRecord[]>(`/receipts/?limit=${limit}&offset=${offset}`),
    getById: (id: number) =>
      request<ReceiptRecord>(`/receipts/${id}`),
    pushToFirefly: (id: number, force = false) =>
      request<ReceiptRecord>(`/receipts/${id}/push-to-firefly`, {
        method: 'POST',
        body: JSON.stringify({ force: Boolean(force) }),
      }),
  },

  workflows: {
    mealVoucherSplit: (data: {
      purchase_date: string;
      destination_account_id: number;
      destination_account_name: string;
      ticket_account_id: number;
      ticket_count: number;
      ticket_unit_value: number;
      card_account_id: number;
      total_amount: number;
      description?: string;
    }) => request<MealVoucherSplitResponse>('/workflows/meal-voucher-split', { method: 'POST', body: JSON.stringify(data) }),
  },

  sharedSubscriptions: {
    list: () => request<SharedSubscription[]>('/shared-subscriptions'),
    get: (slug: string) =>
      request<SharedSubscription>(`/shared-subscriptions/${encodeURIComponent(slug)}`),
    update: (slug: string, data: SharedSubscriptionConfigUpdate) =>
      request<SharedSubscription>(`/shared-subscriptions/${encodeURIComponent(slug)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    preview: (slug: string, data: SubscriptionPreviewRequest, signal?: AbortSignal) =>
      request<SubscriptionPreviewResponse>(
        `/shared-subscriptions/${encodeURIComponent(slug)}/preview`,
        {
          method: 'POST',
          body: JSON.stringify(data),
          ...(signal ? { signal } : {}),
        }
      ),
    execute: (slug: string, data: SubscriptionExecuteRequest) =>
      request<SubscriptionExecuteResponse>(
        `/shared-subscriptions/${encodeURIComponent(slug)}/execute`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      ),
  },

  musicOrders: {
    listStores: () => request<MusicStoreInfo[]>('/music-orders/stores'),
    parseReceipt: (params: {
      store_account_id: number;
      raw_text?: string;
      file?: File | null;
      signal?: AbortSignal;
    }) => {
      const formData = new FormData();
      formData.append('store_account_id', String(params.store_account_id));
      if (params.raw_text && params.raw_text.trim()) {
        formData.append('raw_text', params.raw_text);
      }
      if (params.file) {
        formData.append('file', params.file);
      }
      return request<MusicOrderParseResponse>('/music-orders/parse', {
        method: 'POST',
        body: formData,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    },
    create: (payload: MusicOrderCreateRequest) =>
      request<MusicOrderRead>('/music-orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    list: (params?: {
      store_account_id?: number;
      provider?: string;
      include_excluded?: boolean;
      signal?: AbortSignal;
    }) => {
      const searchParams = new URLSearchParams();
      if (params?.store_account_id !== undefined) {
        searchParams.append('store_account_id', String(params.store_account_id));
      }
      if (params?.provider) {
        searchParams.append('provider', params.provider);
      }
      if (params?.include_excluded !== undefined) {
        searchParams.append('include_excluded', String(params.include_excluded));
      }
      const qs = searchParams.toString();
      return request<MusicOrderRead[]>(
        qs ? `/music-orders?${qs}` : '/music-orders',
        params?.signal ? { signal: params.signal } : undefined
      );
    },
    sync: () =>
      request<MusicOrderSyncResponse>('/music-orders/sync', {
        method: 'POST',
      }),
    update: (orderId: number, payload: MusicOrderUpdateRequest) =>
      request<MusicOrderRead>(`/music-orders/${orderId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
  },

  people: {
    list: () => request<Person[]>('/people'),
    get: (id: number) => request<Person>(`/people/${id}`),
    create: (data: PersonCreatePayload) =>
      request<Person>('/people', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: number, data: PersonUpdatePayload) =>
      request<Person>(`/people/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    delete: (id: number) =>
      request<void>(`/people/${id}`, {
        method: 'DELETE',
      }),
    addAccount: (personId: number, data: PersonAccountLinkCreate) =>
      request<Person>(`/people/${personId}/accounts`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    bulkAddAccounts: (personId: number, accounts: PersonAccountLinkCreate[]) =>
      request<Person>(`/people/${personId}/accounts/bulk`, {
        method: 'POST',
        body: JSON.stringify({ accounts }),
      }),
    removeAccount: (personId: number, fireflyAccountId: number) =>
      request<void>(`/people/${personId}/accounts/${fireflyAccountId}`, {
        method: 'DELETE',
      }),
    suggestions: (signal?: AbortSignal) =>
      request<PersonSuggestion[]>(
        '/people/suggestions',
        signal ? { signal } : undefined
      ),
  },
};

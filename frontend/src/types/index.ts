export type AppEnv = 'prod' | 'dev';

export interface EnvironmentStatus {
  app_env: AppEnv;
  firefly_writes_enabled: boolean;
  firefly_writes_expires_at: string | null;
  auto_relock_minutes: number;
}

export type AppTab =
  | 'al-volo'
  | 'stores'
  | 'accounts-and-chains'
  | 'catalog'
  | 'workflows'
  | 'workbench'
  | 'music-orders';

export type MusicStoreProvider = 'beatport' | 'traxsource' | 'qobuz' | 'bandcamp';

export type AccountRole =
  | 'unclassified'
  | 'person'
  | 'chain'
  | 'local_business'
  | 'physical_store'
  | 'ecommerce'
  | 'service'
  | 'music_store'
  | 'independent';

export interface AccountMetadata {
  firefly_account_id: number;
  role: AccountRole;
  category?: string | null;
  is_inherited_category?: boolean;
  business_types?: string[];
  inherited_business_types?: string[];
  effective_business_types?: string[];
  company_id?: number | null;
  company_name?: string | null;
  music_store_provider?: MusicStoreProvider | null;
  person_id?: number | null;
  person_name?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface AccountMetadataUpdate {
  role: AccountRole;
  category?: string | null;
  business_types?: string[];
  company_id?: number | null;
  music_store_provider?: MusicStoreProvider | null;
  person_id?: number | null;
  notes?: string | null;
}

export type SaleMode = 'packaged' | 'loose_weight';

export interface Tag {
  id: number;
  name: string;
  firefly_tag_id?: number | null;
  group: string;
  color: string;
}

export interface TagImplication {
  child_tag_id: number;
  parent_tag_id: number;
}

export type ImplicationImpactAction = 'add' | 'remove';

export interface ImplicationImpactItem {
  product_id: number;
  product_name: string;
  before_tags: string[];
  after_tags: string[];
  affected_firefly_transactions: number;
  affected_firefly_splits: number;
  has_active_sync_job: boolean;
}

export interface ImplicationImpactResponse {
  action: ImplicationImpactAction;
  child_tag_id: number;
  parent_tag_id: number;
  child_tag_name: string;
  parent_tag_name: string;
  affected_items: ImplicationImpactItem[];
  total_affected_items: number;
  total_affected_transactions: number;
  total_affected_splits: number;
}

export interface TagSyncResponse {
  synced_count: number;
  created_count: number;
  updated_count: number;
  tags: Tag[];
}

export interface FireflyCategoryBrief {
  id: number;
  name: string;
}

export interface FireflyTagBrief {
  id: number;
  name: string;
}

export interface ItemFireflyAlias {
  id: number;
  product_id: number;
  raw_description: string;
  normalized_description: string;
  company_id?: number | null;
  firefly_account_id?: number | null;
  scope_key?: string;
  created_at: string;
}

export interface Brand {
  id: number;
  name: string;
  is_private_label: boolean;
  notes?: string;
}

export interface Company {
  id: number;
  name: string;
  default_category?: string;
  business_types?: string[];
  notes?: string;
  store_count?: number;
}

export interface Product {
  id: number;
  name: string;
  brand_id?: number;
  barcode?: string;
  sale_mode: SaleMode;
  pack_count: number;
  unit_size: number;
  default_unit: string;
  package_size: number;
  firefly_category_id?: number | null;
  firefly_category_name?: string | null;
  notes?: string;
  brand?: Brand;
  tags: Tag[];
  effective_tags?: Tag[];
  aliases?: ItemFireflyAlias[];
  affected_firefly_count?: number;
  firefly_description?: string;
}

export type VerificationStatus = 'missing' | 'needs_review' | 'verified';

export interface PriceRecord {
  id: number;
  product_id: number;
  firefly_account_id: number;
  receipt_line_total?: number | null;
  store_name?: string;
  recorded_date: string;
  recorded_time?: string | null;
  regular_price: number;
  paid_price: number;
  is_discount: boolean;
  discount_type?: string;
  discount_note?: string;
  quantity: number | null;
  unit: string;
  package_size?: number | null;
  normalized_unit_price?: number | null;
  normalized_regular_price?: number | null;
  firefly_transaction_id?: number | null;
  transaction_journal_id?: number | null;
  source_type?: string;
  verification_status?: VerificationStatus;
  merge_group_id?: number | null;
  merged_split_count?: number;
  merged_part_prices?: number[];
  notes?: string | null;
  product?: Product;
}

export interface DealAnalysis {
  current_price: number;
  regular_price: number;
  discount_pct: number;
  all_time_low: number;
  baseline_regular_price: number;
  deal_rating: 'ALL_TIME_LOW' | 'GREAT_DEAL' | 'GOOD_DEAL' | 'REGULAR';
  normalized_current_price?: number | null;
  normalized_all_time_low?: number | null;
  normalized_baseline_regular_price?: number | null;
}

export interface ProductPriceSummary {
  product_id: number;
  record_count: number;
  latest_recorded_date?: string | null;
  latest_paid_price?: number | null;
  latest_normalized_unit_price?: number | null;
  normalized_unit_label: string;
  analysis: DealAnalysis | null;
}

export interface MealVoucherSplitResponse {
  ticket_amount: number;
  card_remainder: number;
}

export interface FireflyExpenseAccountBrief {
  id: number;
  name: string;
}

export interface FireflyLiabilityAccount {
  id: number;
  name: string;
  active: boolean;
  currency_code?: string | null;
  liability_type?: string | null;
  current_balance?: string | null;
  person_id?: number | null;
  person_name?: string | null;
}

export interface RefundAccountMapping {
  liability_account_id: number;
  store_account_id: number;
  history_status: 'pending' | 'completed' | 'failed';
  history_error: string | null;
}

export type RefundProposalCandidate = { store_account_id: number } & (
  | { basis: 'evidence'; evidence_count: number; latest_evidence_date: string }
  | { basis: 'name'; evidence_count: 0; latest_evidence_date: null }
);

export interface RefundProposal {
  liability_account_id: number;
  candidates: RefundProposalCandidate[];
  more_candidates: number;
}

export interface FireflyExpenseAccount {
  id: number;
  name: string;
  active: boolean;
  role?: AccountRole;
  category?: string | null;
  is_inherited_category?: boolean;
  business_types?: string[];
  inherited_business_types?: string[];
  effective_business_types?: string[];
  company_id?: number | null;
  company_name?: string | null;
  music_store_provider?: MusicStoreProvider | null;
  currency_code?: string | null;
  person_id?: number | null;
  person_name?: string | null;
}

export const COMMON_BUSINESS_TYPES = [
  'Supermarket',
  'Bar/Cafe',
  'Restaurant',
  'Pharmacy',
  'Tobacconist',
  'Bakery',
  'Gas Station',
  'Carwash',
  'Gym',
  'Hairdresser',
  'Florist',
  'Bookstore',
  'Electronics',
  'Clothing',
  'Pet Shop',
  'Hardware Store',
  'Dry Cleaner',
  'Airport',
  'Nightclub',
  'Hotel',
] as const;

export type AssetAccountType =
  | 'standard'
  | 'bank_account'
  | 'cash'
  | 'digital_credit'
  | 'investment_account'
  | 'meal_voucher';

export interface FireflyAssetAccount {
  id: number;
  name: string;
  current_balance: string;
  active?: boolean;
  include_net_worth?: boolean;
  currency_code?: string | null;
  asset_type: AssetAccountType;
  voucher_unit_value?: number | null;
  default_revenue_account_id?: number | null;
  default_revenue_account_name?: string | null;
  default_recharge_description?: string | null;
  notes?: string | null;
  usable_vouchers?: number | null;
  is_preferred_voucher?: boolean;
  is_exact_multiple: boolean;
  balance_discrepancy: number;
}

export interface FireflyRevenueAccount {
  id: number;
  name: string;
  active?: boolean;
  currency_code?: string | null;
  person_id?: number | null;
  person_name?: string | null;
}

export interface AssetAccountMetadataUpdate {
  asset_type: AssetAccountType;
  voucher_unit_value?: number | null;
  default_revenue_account_id?: number | null;
  default_recharge_description?: string | null;
  notes?: string | null;
}

export interface VoucherRechargeRequest {
  count: number;
  recharge_date: string;
  recharge_time: string;
  revenue_account_id?: number | null;
  description?: string | null;
  notes?: string | null;
}

export interface VoucherRechargeResponse {
  firefly_transaction_id: number;
  account_id: number;
  revenue_account_id: number;
  count: number;
  unit_value: number;
  amount: number;
  current_balance: string;
  usable_vouchers: number;
  is_exact_multiple: boolean;
  balance_discrepancy: number;
}

export type MeasureUnit = 'g' | 'kg' | 'ml' | 'l' | 'pcs';
export type PaymentMode = 'single' | 'split_vouchers';
export type EntryMode = 'grid' | 'stream';

export interface DraftReceiptItem {
  temp_id: string;
  product_id: number;
  product_name: string;
  brand_name?: string;
  sale_mode?: SaleMode;
  pack_count?: number;
  unit_size?: number;
  firefly_category_name?: string | null;
  effective_tag_names?: string[];
  quantity: number;
  unit: MeasureUnit;
  package_size: number;
  paid_price: number;
  total_price?: number;
  regular_price?: number;
  is_discount: boolean;
  line_total: number;
}

export interface ReceiptItemPayload {
  product_id: number;
  quantity: number;
  unit?: MeasureUnit;
  package_size?: number;
  paid_price?: number;
  total_price?: number;
  regular_price?: number;
  regular_total_price?: number;
  is_discount: boolean;
}

export interface ReceiptCreatePayload {
  firefly_account_id: number;
  purchase_date: string;
  purchase_time: string;
  basket_discount: number;
  source_account_id?: number | null;
  payment_mode: PaymentMode;
  voucher_account_id?: number | null;
  voucher_count: number;
  voucher_unit_value: number;
  group_title?: string;
  notes?: string;
  items: ReceiptItemPayload[];
}

export interface ReceiptAttachment {
  id: number;
  receipt_id: number;
  filename: string;
  stored_path: string;
  file_type: string;
  file_size_bytes: number;
  sha256_hash: string;
  uploaded_at: string;
}

export interface ReceiptItemRecord {
  id: number;
  receipt_id: number;
  product_id: number;
  quantity: number;
  unit: string;
  package_size: number;
  paid_price: number;
  regular_price?: number | null;
  is_discount: boolean;
  line_total: number;
  product?: Product;
}

export interface ReceiptRecord {
  id: number;
  firefly_account_id: number;
  store_name?: string;
  purchase_date: string;
  purchase_time?: string | null;
  total_amount: number;
  basket_discount: number;
  source_account_id?: number | null;
  payment_mode: PaymentMode;
  voucher_account_id?: number | null;
  voucher_count: number;
  voucher_unit_value: number;
  firefly_transaction_id?: number | null;
  firefly_voucher_transaction_id?: number | null;
  group_title?: string | null;
  notes?: string | null;
  created_at: string;
  items: ReceiptItemRecord[];
  attachments: ReceiptAttachment[];
}

export interface ProductPriceHistoryResponse {
  product_id: number;
  product_name: string;
  brand?: string | null;
  default_unit: string;
  analysis: DealAnalysis | null;
  records: PriceRecord[];
  refund_merge_groups: { merge_group_id: number; status: 'needs_review' | 'returned' }[];
}

export interface FireflySyncStatus {
  last_full_sync_at?: string | null;
  last_incremental_sync_at?: string | null;
  high_watermark_date?: string | null;
  total_cached_splits: number;
  unassociated_count: number;
  linked_count?: number;
  ignored_count: number;
  needs_attention_count?: number;
}

export interface SyncTransactionsResponse {
  status: 'synced' | 'skipped_cooldown' | 'requires_full_sync';
  mode: 'incremental' | 'full';
  splits_upserted: number;
  last_full_sync_at?: string | null;
  last_incremental_sync_at?: string | null;
  high_watermark_date?: string | null;
}

export interface CategoryBacklogCount {
  category_name: string | null;
  count: number;
}

export interface ChainFilterOption {
  id: number;
  name: string;
  count: number;
}

export interface StoreFilterOption {
  account_id: number;
  name: string;
  company_id?: number | null;
  count: number;
}

export type BacklogStatusFilter = 'unassociated' | 'needs_attention' | 'linked' | 'ignored';
export type AliasScope = 'auto' | 'global' | 'chain' | 'store' | 'none';

export interface BacklogGroup {
  normalized_description: string;
  sample_description: string;
  category_name: string | null;
  occurrence_count: number;
  total_amount: number;
  latest_date: string;
  sample_stores: string[];
  sample_tags?: string[];
  journal_ids: number[];
  suggested_product_id?: number | null;
  suggested_product_name?: string | null;
  suggested_scope?: string | null;
  linked_product_id?: number | null;
  linked_product_name?: string | null;
  chain_count?: number;
  store_count?: number;
}

export interface BacklogResponse {
  total_unassociated: number;
  linked_count: number;
  ignored_count: number;
  needs_attention_count?: number;
  refund_review_count: number;
  category_counts: CategoryBacklogCount[];
  available_chains?: ChainFilterOption[];
  available_stores?: StoreFilterOption[];
  groups: BacklogGroup[];
}

export interface RefundCandidate {
  // A receipt line candidate has receipt_item_id; a historical purchase candidate has purchase_journal_id.
  receipt_item_id: number | null;
  purchase_journal_id: number | null;
  product_id: number;
  product_name: string;
  quantity: number;
  line_total: number;
  regular_price: number | null;
  is_discount: boolean;
  // partial_refund only: the paid price each basis would record.
  checkout_paid_price: number | null;
  net_paid_price: number | null;
}

export type PartialRefundAnswer =
  | { purchase_journal_id: number; basis: 'checkout' | 'net' }
  | { receipt_item_id: number; basis: 'checkout' | 'net' }
  | { none_of_these: true };

export interface OrphanPriceLine {
  receipt_id: number;
  receipt_item_id: number;
  paid_price: number;
}

export interface OrphanPrice {
  price_record_id: number;
  paid_price: number;
  verification_status: string;
  notes: string | null;
}

export interface RefundReviewCase {
  kind: 'ambiguous_receipt' | 'partial_receipt' | 'partial_merge' | 'unmatched_receipt' | 'unmatched_price' | 'orphan_price'
    | 'partial_refund' | 'partial_return';
  journal_ids: number[];
  store_account_id: number | null;
  purchase_date: string | null;
  description: string;
  amount: number | null;
  firefly_transaction_id: number | null;
  receipt_id: number | null;
  receipt_item_id: number | null;
  merge_group_id: number | null;
  returned_units?: number;
  total_units?: number;
  candidates: RefundCandidate[];
  lines: OrphanPriceLine[];
  prices: OrphanPrice[];
  orphan_count: number;
}

export interface RefundReviewPage {
  total: number;
  items: RefundReviewCase[];
}

export interface AttentionSplitItem {
  price_record_id: number;
  product_id: number;
  product_name: string;
  brand_name?: string | null;
  sale_mode: SaleMode;
  default_unit: string;
  transaction_journal_id?: number | null;
  firefly_transaction_id?: number | null;
  split_description?: string | null;
  category_name?: string | null;
  firefly_account_id: number;
  store_name: string;
  company_id?: number | null;
  company_name?: string | null;
  recorded_date: string;
  paid_price: number;
  regular_price: number;
  is_discount: boolean;
  quantity: number | null;
  unit: string;
  package_size?: number | null;
  normalized_unit_price?: number | null;
  normalized_regular_price?: number | null;
  verification_status: VerificationStatus;
  notes?: string | null;
}

export interface AttentionQueueResponse {
  missing_count: number;
  needs_review_count: number;
  available_chains: ChainFilterOption[];
  available_stores: StoreFilterOption[];
  items: AttentionSplitItem[];
}

export interface SplitPriceSummary {
  id: number;
  quantity: number | null;
  unit: string;
  package_size?: number | null;
  regular_price: number;
  paid_price: number;
  is_discount: boolean;
  normalized_unit_price?: number | null;
  normalized_regular_price?: number | null;
  verification_status: VerificationStatus;
  notes?: string | null;
}

export interface BacklogSplitDetail {
  transaction_journal_id: number;
  firefly_transaction_id: number;
  tx_date: string;
  amount: number;
  description: string;
  tags: string[];
  linked_product_id?: number | null;
  linked_product_name?: string | null;
  is_ignored: boolean;
  price_record?: SplitPriceSummary | null;
}

export interface BacklogStoreBucket {
  firefly_account_id?: number | null;
  store_name: string;
  company_id?: number | null;
  occurrence_count: number;
  total_amount: number;
  journal_ids: number[];
  suggested_product_id?: number | null;
  suggested_product_name?: string | null;
  suggested_scope?: string | null;
  splits: BacklogSplitDetail[];
}

export interface BacklogChainBucket {
  company_id: number;
  company_name: string;
  occurrence_count: number;
  total_amount: number;
  journal_ids: number[];
  suggested_product_id?: number | null;
  suggested_product_name?: string | null;
  suggested_scope?: string | null;
  stores: BacklogStoreBucket[];
}

export interface BacklogSplitsResponse {
  normalized_description: string;
  category_name?: string | null;
  status: 'unassociated' | 'linked' | 'ignored';
  occurrence_count: number;
  total_amount: number;
  chains: BacklogChainBucket[];
  unchained_stores: BacklogStoreBucket[];
}

export interface FailedTransactionRewrite {
  firefly_transaction_id: number;
  error: string;
  split_count?: number;
}

export type FireflySyncJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed';

export type FireflySyncJobType = 'backlog_link' | 'product_propagate';

export interface FireflySyncJob {
  id: number;
  job_type: FireflySyncJobType;
  product_id: number;
  product_name: string;
  status: FireflySyncJobStatus;
  total_transactions: number;
  processed_transactions: number;
  updated_transactions: number;
  total_splits: number;
  processed_splits: number;
  linked_splits: number;
  updated_splits: number;
  failed_count: number;
  failed_transactions: FailedTransactionRewrite[];
  target_journal_ids: number[];
  error_message?: string | null;
  dismissed_at?: string | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface BatchPropagateResponse {
  jobs: FireflySyncJob[];
  skipped_active_product_ids: number[];
}

export interface ItemAnalyticsSummary {
  product_id: number;
  product_name: string;
  brand_name?: string | null;
  firefly_category_name?: string | null;
  sale_mode: SaleMode;
  default_unit: string;
  effective_tag_names: string[];
  total_spend: number;
  purchase_count: number;
  min_unit_price?: number | null;
  median_unit_price?: number | null;
  latest_unit_price?: number | null;
  normalized_unit_label: string;
}

export interface TagAnalyticsResponse {
  total_spend: number;
  total_purchases: number;
  matching_item_count: number;
  applied_tags: Tag[];
  items: ItemAnalyticsSummary[];
}

export type MusicTrackKind = 'track' | 'album';
export type MusicOrderOrigin = 'companion' | 'firefly_import';

export interface MusicStoreInfo {
  id: number;
  name: string;
  provider: MusicStoreProvider;
  supports_bulk_import: boolean;
  import_hint: string;
}

export interface MusicOrderTrackInput {
  track_name: string;
  artist?: string | null;
  title?: string | null;
  audio_format?: string | null;
  item_kind: MusicTrackKind;
  amount_cents: number;
}

export interface MusicOrderTrackRead {
  id?: number | null;
  transaction_journal_id?: number | null;
  position: number;
  track_name: string;
  artist?: string | null;
  title?: string | null;
  audio_format?: string | null;
  item_kind: MusicTrackKind;
  amount_cents: number;
}

export interface MusicOrderParseResponse {
  store_account_id: number;
  provider: MusicStoreProvider;
  purchase_date: string;
  purchase_time?: string | null;
  external_order_id?: string | null;
  group_title?: string | null;
  total_cents: number;
  tracks: MusicOrderTrackRead[];
  warnings: string[];
  duplicate_warning?: string | null;
}

export interface MusicOrderCreateRequest {
  store_account_id: number;
  source_account_id: number;
  purchase_date: string;
  purchase_time?: string | null;
  group_title?: string | null;
  external_order_id?: string | null;
  notes?: string | null;
  tracks: MusicOrderTrackInput[];
}

export interface MusicOrderUpdateRequest {
  is_excluded?: boolean;
  notes?: string | null;
}

export interface MusicOrderRead {
  id: number;
  firefly_transaction_id: number;
  store_account_id: number;
  store_name: string;
  store_provider: MusicStoreProvider;
  source_account_id?: number | null;
  source_account_name?: string | null;
  purchase_date: string;
  purchase_time?: string | null;
  group_title?: string | null;
  total_cents: number;
  external_order_id?: string | null;
  origin: MusicOrderOrigin;
  is_excluded: boolean;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  tracks: MusicOrderTrackRead[];
}

export interface MusicOrderSyncResponse {
  stores_scanned: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped_non_track: number;
}

export type PersonAccountType = 'expense' | 'liability' | 'revenue';

export interface PersonAccountLinkCreate {
  firefly_account_id: number;
  account_type: PersonAccountType;
}

export interface PersonAccountLink {
  firefly_account_id: number;
  account_type: PersonAccountType;
  currency_code: string;
  account_name: string | null;
  active: boolean | null;
  current_balance: string | null;
  created_at: string;
}

export interface Person {
  id: number;
  display_name: string;
  notes?: string | null;
  created_at: string;
  updated_at: string;
  firefly_enriched: boolean;
  accounts: PersonAccountLink[];
}

export interface PersonCreatePayload {
  display_name: string;
  notes?: string | null;
  accounts?: PersonAccountLinkCreate[];
}

export interface PersonUpdatePayload {
  display_name?: string;
  notes?: string | null;
}

export type PersonSuggestionConflictKind = 'existing_person_slot' | 'duplicate_in_group';

export interface PersonSuggestedAccount {
  firefly_account_id: number;
  account_type: PersonAccountType;
  account_name: string;
  currency_code: string;
  slot_conflict: boolean;
  conflict_kind?: PersonSuggestionConflictKind | null;
  conflict_reason?: string | null;
  selected_by_default: boolean;
}

export interface PersonSuggestion {
  mode: 'attach_existing' | 'create_new';
  existing_person_id?: number | null;
  suggested_name: string;
  accounts: PersonSuggestedAccount[];
}

export interface FireflyBillBrief {
  id: number;
  name: string;
  active: boolean;
  amount_min?: string | null;
  amount_max?: string | null;
  currency_code?: string | null;
  repeat_freq?: string | null;
}

export interface SharedSubscriptionMemberConfigItem {
  person_id: number;
  weight: number;
}

export interface SharedSubscriptionConfigUpdate {
  currency_code: string;
  total_amount_cents: number;
  self_weight: number;
  default_rounding_target_person_id: number | null;
  personal_expense_account_id: number;
  bill_id: number | null;
  credit_asset_account_id: number | null;
  personal_category_name: string | null;
  member_category_name: string | null;
  personal_tags: string[];
  member_tags: string[];
  members: SharedSubscriptionMemberConfigItem[];
}

export interface SharedSubscriptionMember {
  person_id: number;
  display_name: string;
  weight: number;
  sort_order: number;
  liability_account_id: number | null;
  liability_account_name: string | null;
  has_valid_liability: boolean;
}

export interface SharedSubscription {
  id: number;
  slug: string;
  display_name: string;
  title_template: string;
  default_month_offset: number;
  supports_mixed_credit: boolean;
  currency_code: string;
  total_amount_cents: number;
  self_weight: number;
  default_rounding_target_person_id: number | null;
  personal_expense_account_id: number | null;
  personal_expense_account_name: string | null;
  bill_id: number | null;
  bill_name: string | null;
  credit_asset_account_id: number | null;
  credit_asset_account_name: string | null;
  live_credit_balance_cents: number | null;
  last_fallback_asset_account_id: number | null;
  last_fallback_asset_account_name: string | null;
  personal_category_name: string | null;
  member_category_name: string | null;
  personal_tags: string[];
  member_tags: string[];
  is_configured: boolean;
  missing_config_reasons: string[];
  firefly_enriched: boolean;
  max_participants?: number | null;
  members: SharedSubscriptionMember[];
  created_at: string;
  updated_at: string;
}

export interface MonthlyMemberOverride {
  person_id: number;
  weight: number;
}

export interface SubscriptionPreviewRequest {
  charge_date: string;
  charge_time: string;
  billing_month: number;
  billing_year: number;
  fallback_asset_account_id?: number | null;
  credit_amount_cents: number;
  rounding_target_person_id?: number | null;
  override_total_amount_cents?: number | null;
  override_self_weight?: number | null;
  member_overrides?: MonthlyMemberOverride[] | null;
}

export interface SubscriptionExecuteRequest extends SubscriptionPreviewRequest {
  allow_duplicate: boolean;
}

export interface ParticipantShare {
  recipient_key: string;
  person_id: number | null;
  display_name: string;
  weight: number;
  amount_cents: number;
  is_rounding_recipient: boolean;
  destination_account_id: number;
  destination_account_name: string;
  is_self: boolean;
}

export interface PlannedSplit {
  recipient_key: string;
  display_name: string;
  is_self: boolean;
  amount_cents: number;
  destination_account_id: number;
  destination_account_name: string;
  category_name?: string | null;
  bill_id?: number | null;
  tags: string[];
}

export interface PlannedTransactionGroup {
  role: 'credit' | 'card';
  source_account_id: number;
  source_account_name: string;
  total_cents: number;
  splits: PlannedSplit[];
}

export interface PlannerWarning {
  code: string;
  message: string;
}

export interface DuplicateMatch {
  transaction_group_id: number;
  date: string;
  amount: string;
  description: string;
  source_name?: string | null;
}

export interface SubscriptionPreviewResponse {
  description: string;
  charge_timestamp: string;
  total_amount_cents: number;
  credit_amount_cents: number;
  card_amount_cents: number;
  unit_ceil_cents: number;
  remainder_cents: number;
  active_rounding_target_person_id: number | null;
  shares: ParticipantShare[];
  planned_transactions: PlannedTransactionGroup[];
  warnings: PlannerWarning[];
  duplicate_matches: DuplicateMatch[];
  requires_duplicate_confirmation: boolean;
}

export interface CreatedTransactionSummary {
  role: 'credit' | 'card';
  firefly_transaction_id?: number | null;
  source_account_id: number;
  source_account_name: string;
  total_cents: number;
  split_count: number;
}

export interface SubscriptionExecuteResponse {
  slug: string;
  description: string;
  charge_timestamp: string;
  total_amount_cents: number;
  credit_amount_cents: number;
  card_amount_cents: number;
  transactions_created: number;
  created_transactions: CreatedTransactionSummary[];
  warnings: PlannerWarning[];
}

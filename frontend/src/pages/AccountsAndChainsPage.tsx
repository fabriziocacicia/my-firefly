import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { api } from '../api/client';
import {
  invalidateAfterAccountMutation,
  invalidateAfterAssetOrSubscriptionMutation,
  queryKeys,
} from '../lib/queryKeys';
import {
  FireflyExpenseAccount,
  FireflyAssetAccount,
  FireflyLiabilityAccount,
  FireflyRevenueAccount,
  Company,
  MusicStoreProvider,
  Person,
  RefundAccountMapping,
} from '../types';
import { AssetAccountsTab } from '../components/accounts/AssetAccountsTab';
import { AssetAccountConfigModal } from '../components/accounts/AssetAccountConfigModal';
import { VoucherRechargeModal } from '../components/accounts/VoucherRechargeModal';
import { AccountClassificationModal } from '../components/accounts/AccountClassificationModal';
import { ChainFormModal } from '../components/accounts/ChainFormModal';
import { ExpenseAccountsTab } from '../components/accounts/ExpenseAccountsTab';
import { ChainsTab } from '../components/accounts/ChainsTab';
import { PeopleTab } from '../components/accounts/PeopleTab';
import { RefundAccountsTab } from '../components/accounts/RefundAccountsTab';
import { AccountFilter, normalizeRole } from '../components/accounts/roleUtils';
import { AlertCircle, Building2, RefreshCw, RotateCcw, Store, Users, Wallet } from 'lucide-react';

export type AccountsRouteTab = 'accounts' | 'chains' | 'people' | 'assets' | 'refunds';

export interface AccountsRouteSearch {
  q?: string;
  filter?: AccountFilter;
}

export interface AccountsAndChainsPageProps {
  routeTab?: AccountsRouteTab;
  onRouteTabChange?: (tab: AccountsRouteTab, search?: AccountsRouteSearch) => void;
  routeSearch?: AccountsRouteSearch;
  onRouteSearchChange?: (search: AccountsRouteSearch) => void;
}

const noAccounts: FireflyExpenseAccount[] = [];
export const AccountsAndChainsPage: React.FC<AccountsAndChainsPageProps> = ({
  routeTab,
  onRouteTabChange,
  routeSearch,
  onRouteSearchChange,
}) => {
  const queryClient = useContext(QueryClientContext);
  const [expenseDirectory, setAccounts] = useState<FireflyExpenseAccount[] | null>(null);
  const accounts = expenseDirectory ?? noAccounts;
  const [assetAccounts, setAssetAccounts] = useState<FireflyAssetAccount[]>([]);
  const [revenueAccounts, setRevenueAccounts] = useState<FireflyRevenueAccount[]>([]);
  const [liabilityAccounts, setLiabilityAccounts] = useState<FireflyLiabilityAccount[]>([]);
  const [refundMappings, setRefundMappings] = useState<RefundAccountMapping[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(routeSearch?.q ?? '');
  const [localFilter, setLocalFilter] = useState<AccountFilter>(routeSearch?.filter ?? 'all');
  const [localTab, setLocalTab] = useState<AccountsRouteTab>('accounts');
  const activeTab = routeTab ?? localTab;
  const filter = routeSearch ? routeSearch.filter ?? 'all' : localFilter;
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onRouteSearchChangeRef = useRef(onRouteSearchChange);
  onRouteSearchChangeRef.current = onRouteSearchChange;
  const routeFilterRef = useRef(filter);
  routeFilterRef.current = filter;

  useEffect(() => {
    setSearch(routeSearch?.q ?? '');
  }, [routeSearch?.q]);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
    };
  }, [activeTab]);

  const setActiveTab = (nextTab: AccountsRouteTab) => {
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (onRouteTabChange) {
      onRouteTabChange(nextTab);
    } else {
      setLocalTab(nextTab);
    }
  };

  const handleSearchChange = (nextSearch: string) => {
    setSearch(nextSearch);
    if (!onRouteSearchChange) return;
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }
    searchDebounceRef.current = window.setTimeout(() => {
      searchDebounceRef.current = null;
      onRouteSearchChangeRef.current?.({
        ...(nextSearch.trim() ? { q: nextSearch } : {}),
        ...(routeFilterRef.current !== 'all' ? { filter: routeFilterRef.current } : {}),
      });
    }, 200);
  };

  const setFilter = (nextFilter: AccountFilter) => {
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    setLocalFilter(nextFilter);
    if (onRouteSearchChange) {
      onRouteSearchChange({
        ...(search.trim() ? { q: search } : {}),
        ...(nextFilter !== 'all' ? { filter: nextFilter } : {}),
      });
    }
  };
  const [configuringAsset, setConfiguringAsset] = useState<FireflyAssetAccount | null>(null);
  const [rechargingAsset, setRechargingAsset] = useState<FireflyAssetAccount | null>(null);

  // Unified Classification Modal State
  const [classifyingAccount, setClassifyingAccount] = useState<FireflyExpenseAccount | null>(null);

  // Manage Companies Modal State
  const [editingCompany, setEditingCompany] = useState<Company | null>(null);
  const [companyModalOpen, setCompanyModalOpen] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = async (forceRefresh: boolean = false) => {
    setLoading(true);
    setLoadError(null);
    try {
      if (forceRefresh && queryClient) {
        await invalidateAfterAccountMutation(queryClient);
      }
      const cachedFetch = <T,>(key: readonly unknown[], fn: () => Promise<T>): Promise<T> =>
        queryClient
          ? queryClient.fetchQuery({ queryKey: key, queryFn: fn })
          : fn();

      const [accsRes, compsRes, catsRes, assetsRes, revsRes, liabsRes, peopleRes, refundsRes] =
        await Promise.allSettled([
          cachedFetch(queryKeys.expenseAccounts.all, () => api.firefly.listExpenseAccounts()),
          cachedFetch(queryKeys.companies.all, () => api.companies.list()),
          cachedFetch(queryKeys.categories.all, () => api.categories.list()),
          cachedFetch(queryKeys.assetAccounts.all, () => api.firefly.getAssetAccounts()),
          cachedFetch(queryKeys.revenueAccounts.all, () => api.firefly.getRevenueAccounts()),
          cachedFetch(queryKeys.liabilityAccounts.all, () => api.firefly.getLiabilityAccounts()),
          cachedFetch(queryKeys.people.all, () => api.people.list()),
          cachedFetch(queryKeys.refundMappings.all, () => api.refundMappings.list()),
        ]);

      if (accsRes.status === 'fulfilled') {
        setAccounts(accsRes.value);
      } else {
        setAccounts(null);
        console.error('Failed to load accounts:', accsRes.reason);
      }

      if (compsRes.status === 'fulfilled') {
        setCompanies(compsRes.value);
      } else {
        console.error('Failed to load companies:', compsRes.reason);
      }

      if (catsRes.status === 'fulfilled') {
        setCategories(catsRes.value);
      } else {
        console.error('Failed to load categories:', catsRes.reason);
      }

      if (assetsRes.status === 'fulfilled') {
        setAssetAccounts(assetsRes.value);
      } else {
        console.error('Failed to load asset accounts:', assetsRes.reason);
      }

      if (revsRes.status === 'fulfilled') {
        setRevenueAccounts(revsRes.value);
      } else {
        console.error('Failed to load revenue accounts:', revsRes.reason);
      }

      if (liabsRes.status === 'fulfilled') {
        setLiabilityAccounts(liabsRes.value);
      } else {
        console.error('Failed to load liability accounts:', liabsRes.reason);
      }

      if (peopleRes.status === 'fulfilled') {
        setPeople(peopleRes.value);
      } else {
        console.error('Failed to load people:', peopleRes.reason);
      }

      if (refundsRes.status === 'fulfilled') {
        setRefundMappings(refundsRes.value);
      } else {
        console.error('Failed to load refund mappings:', refundsRes.reason);
      }

      if (accsRes.status === 'rejected') {
        setLoadError(`Expense accounts error: ${accsRes.reason?.message || 'Failed to fetch'}`);
      } else if (compsRes.status === 'rejected') {
        setLoadError(`Chains error: ${compsRes.reason?.message || 'Failed to fetch'}`);
      } else if (catsRes.status === 'rejected') {
        setLoadError(`Categories error: ${catsRes.reason?.message || 'Failed to fetch'}`);
      } else if (assetsRes.status === 'rejected') {
        setLoadError(`Asset accounts error: ${assetsRes.reason?.message || 'Failed to fetch'}`);
      } else if (revsRes.status === 'rejected') {
        setLoadError(`Revenue accounts error: ${revsRes.reason?.message || 'Failed to fetch'}`);
      } else if (liabsRes.status === 'rejected') {
        setLoadError(`Liability accounts error: ${liabsRes.reason?.message || 'Failed to fetch'}`);
      } else if (peopleRes.status === 'rejected') {
        setLoadError(`People error: ${peopleRes.reason?.message || 'Failed to fetch'}`);
      } else if (refundsRes.status === 'rejected') {
        setLoadError(`Refund mappings error: ${refundsRes.reason?.message || 'Failed to fetch'}`);
      }
    } catch (err: unknown) {
      console.error('Failed to load accounts, companies, and categories:', err);
      setLoadError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  const refreshAssets = async () => {
    if (queryClient) {
      await invalidateAfterAssetOrSubscriptionMutation(queryClient);
      await queryClient.invalidateQueries({ queryKey: queryKeys.revenueAccounts.all });
    }
    const [assetsRes, revsRes] = await Promise.allSettled([
      api.firefly.getAssetAccounts(),
      api.firefly.getRevenueAccounts(),
    ]);
    if (assetsRes.status === 'fulfilled') {
      setAssetAccounts(assetsRes.value);
      queryClient?.setQueryData(queryKeys.assetAccounts.all, assetsRes.value);
    }
    if (revsRes.status === 'fulfilled') {
      setRevenueAccounts(revsRes.value);
      queryClient?.setQueryData(queryKeys.revenueAccounts.all, revsRes.value);
    }
  };

  const refreshRefundMappings = async () => {
    if (queryClient) {
      await queryClient.invalidateQueries({ queryKey: queryKeys.liabilityAccounts.all });
      await queryClient.invalidateQueries({ queryKey: queryKeys.refundMappings.all });
    }
    const [liabsRes, refundsRes] = await Promise.allSettled([
      api.firefly.getLiabilityAccounts(),
      api.refundMappings.list(),
    ]);
    if (liabsRes.status === 'fulfilled') {
      setLiabilityAccounts(liabsRes.value);
      queryClient?.setQueryData(queryKeys.liabilityAccounts.all, liabsRes.value);
    }
    if (refundsRes.status === 'fulfilled') {
      setRefundMappings(refundsRes.value);
      queryClient?.setQueryData(queryKeys.refundMappings.all, refundsRes.value);
    }
  };

  const refundMappedLiabilityIds = useMemo(
    () => new Set(refundMappings.map((m) => m.liability_account_id)),
    [refundMappings]
  );

  useEffect(() => {
    loadData();
  }, []);

  // Collect all existing business types across accounts and companies for quick suggestion
  const allExistingBusinessTypes = useMemo(() => {
    const set = new Set<string>();
    companies.forEach((c) => (c.business_types || []).forEach((t) => set.add(t)));
    accounts.forEach((a) => {
      (a.effective_business_types || a.business_types || []).forEach((t) => set.add(t));
    });
    return Array.from(set);
  }, [companies, accounts]);

  const assignedMusicProviders = useMemo(() => {
    const map: Partial<Record<MusicStoreProvider, { accountId: number; accountName: string }>> = {};
    for (const acc of accounts) {
      if (
        normalizeRole(acc.role, acc.company_id) === 'music_store' &&
        acc.music_store_provider
      ) {
        map[acc.music_store_provider] = {
          accountId: acc.id,
          accountName: acc.name,
        };
      }
    }
    return map;
  }, [accounts]);

  const openClassifyModal = (acc: FireflyExpenseAccount) => {
    setClassifyingAccount(acc);
  };

  const openCompanyModal = (comp?: Company) => {
    setEditingCompany(comp ?? null);
    setCompanyModalOpen(true);
  };

  const handleDeleteCompany = async (comp: Company) => {
    if (
      !window.confirm(
        `Are you sure you want to delete chain "${comp.name}"? Linked stores will be set to unclassified.`
      )
    ) {
      return;
    }

    try {
      await api.companies.delete(comp.id);
      await loadData();
    } catch (err: any) {
      alert(`Failed to delete chain: ${err.message}`);
    }
  };

  const handleViewBranches = (companyName: string) => {
    if (onRouteTabChange) {
      onRouteTabChange('accounts', { q: companyName, filter: 'chains' });
    } else {
      setSearch(companyName);
      setLocalFilter('chains');
      setLocalTab('accounts');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-6 border-b border-slate-200 gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Accounts & Chains
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage Firefly III expense accounts, chains, people, asset accounts, meal vouchers and store refund accounts.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => loadData(true)}
            disabled={loading}
            className="inline-flex items-center px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 shadow-xs transition"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
            Sync from Firefly
          </button>
        </div>
      </div>

      {loadError && (
        <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-500 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            onClick={() => loadData(true)}
            className="font-semibold text-red-800 hover:underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="mt-6 flex flex-wrap border-b border-slate-200 gap-x-6 gap-y-2 text-sm font-semibold">
        <button
          onClick={() => setActiveTab('accounts')}
          className={`pb-3 border-b-2 flex items-center gap-2 transition ${
            activeTab === 'accounts'
              ? 'border-indigo-600 text-indigo-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Store className="w-4 h-4" />
          Expense Accounts ({accounts.length})
        </button>

        <button
          onClick={() => setActiveTab('chains')}
          className={`pb-3 border-b-2 flex items-center gap-2 transition ${
            activeTab === 'chains'
              ? 'border-indigo-600 text-indigo-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Building2 className="w-4 h-4" />
          Chains ({companies.length})
        </button>

        <button
          onClick={() => setActiveTab('people')}
          className={`pb-3 border-b-2 flex items-center gap-2 transition ${
            activeTab === 'people'
              ? 'border-indigo-600 text-indigo-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Users className="w-4 h-4" />
          People ({people.length})
        </button>

        <button
          onClick={() => setActiveTab('assets')}
          className={`pb-3 border-b-2 flex items-center gap-2 transition ${
            activeTab === 'assets'
              ? 'border-indigo-600 text-indigo-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Wallet className="w-4 h-4" />
          Asset Accounts ({assetAccounts.length})
        </button>
        <button
          onClick={() => setActiveTab('refunds')}
          className={`pb-3 border-b-2 flex items-center gap-2 transition ${
            activeTab === 'refunds' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <RotateCcw className="w-4 h-4" />
          Refund Accounts
        </button>
      </div>

      {/* TAB 1: Expense Accounts Directory */}
      {activeTab === 'accounts' ? (
        <ExpenseAccountsTab
          accounts={accounts}
          loading={loading}
          search={search}
          filter={filter}
          onSearchChange={handleSearchChange}
          onFilterChange={setFilter}
          onEditAccount={openClassifyModal}
        />
      ) : activeTab === 'chains' ? (
        /* TAB 2: Chains Management */
        <ChainsTab
          companies={companies}
          loading={loading}
          onNewChain={() => openCompanyModal()}
          onEditChain={(comp) => openCompanyModal(comp)}
          onDeleteChain={handleDeleteCompany}
          onViewBranches={handleViewBranches}
        />
      ) : activeTab === 'people' ? (
        <PeopleTab
          people={people}
          loading={loading}
          expenseAccounts={accounts}
          liabilityAccounts={liabilityAccounts}
          revenueAccounts={revenueAccounts}
          refundMappedLiabilityIds={refundMappedLiabilityIds}
          onChanged={() => loadData(true)}
        />
      ) : activeTab === 'refunds' ? (
        loading ? <p role="status" className="mt-6">Loading account directories…</p> :
          expenseDirectory && (
            <RefundAccountsTab
              stores={expenseDirectory}
              onMappingsChanged={refreshRefundMappings}
            />
          )
      ) : (
        /* TAB 3: Asset Accounts Management */
        <AssetAccountsTab
          assetAccounts={assetAccounts}
          loading={loading}
          onConfigure={(acc) => setConfiguringAsset(acc)}
          onRecharge={(acc) => setRechargingAsset(acc)}
        />
      )}

      {/* Unified Account Classification Modal */}
      {classifyingAccount && (
        <AccountClassificationModal
          account={classifyingAccount}
          companies={companies}
          categories={categories}
          allAvailableBusinessTypes={allExistingBusinessTypes}
          people={people}
          assignedMusicProviders={assignedMusicProviders}
          onClose={() => setClassifyingAccount(null)}
          onSaved={() => loadData(true)}
        />
      )}

      {/* Create / Edit Chain Modal */}
      {companyModalOpen && (
        <ChainFormModal
          company={editingCompany}
          allAvailableBusinessTypes={allExistingBusinessTypes}
          onClose={() => setCompanyModalOpen(false)}
          onSaved={() => loadData(true)}
        />
      )}

      {configuringAsset && (
        <AssetAccountConfigModal
          account={configuringAsset}
          revenueAccounts={revenueAccounts}
          onClose={() => setConfiguringAsset(null)}
          onSaved={refreshAssets}
        />
      )}

      {rechargingAsset && (
        <VoucherRechargeModal
          account={rechargingAsset}
          revenueAccounts={revenueAccounts}
          onClose={() => setRechargingAsset(null)}
          onSuccess={refreshAssets}
        />
      )}
    </div>
  );
};

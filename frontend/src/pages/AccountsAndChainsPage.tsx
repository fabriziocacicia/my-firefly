import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import {
  invalidateAfterAccountMutation,
  invalidateAfterAssetOrSubscriptionMutation,
  queryKeys,
} from '../lib/queryKeys';
import {
  FireflyExpenseAccount,
  FireflyAssetAccount,
  Company,
  MusicStoreProvider,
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
  const queryClient = useQueryClient();
  const directories = useQueries({
    queries: [
      { queryKey: queryKeys.expenseAccounts.all, queryFn: api.firefly.listExpenseAccounts },
      { queryKey: queryKeys.companies.all, queryFn: api.companies.list },
      { queryKey: queryKeys.categories.all, queryFn: api.categories.list },
      { queryKey: queryKeys.assetAccounts.all, queryFn: api.firefly.getAssetAccounts },
      { queryKey: queryKeys.revenueAccounts.all, queryFn: () => api.firefly.getRevenueAccounts() },
      { queryKey: queryKeys.liabilityAccounts.all, queryFn: api.firefly.getLiabilityAccounts },
      { queryKey: queryKeys.people.all, queryFn: api.people.list },
      { queryKey: queryKeys.refundMappings.all, queryFn: api.refundMappings.list },
    ],
  });
  const [expenses, chains, categoryList, assets, revenues, liabilities, contacts, refunds] = directories;
  const expenseDirectory = expenses.isError ? null : expenses.data;
  const accounts = expenseDirectory ?? noAccounts;
  const companies = chains.data ?? [];
  const categories = categoryList.data ?? [];
  const assetAccounts = assets.data ?? [];
  const revenueAccounts = revenues.data ?? [];
  const liabilityAccounts = liabilities.data ?? [];
  const people = contacts.data ?? [];
  const refundMappings = refunds.data ?? [];
  const loading = directories.some(query => query.isPending);
  const syncing = directories.some(query => query.isFetching);
  const failure = ([
    ['Expense accounts', expenses.error],
    ['Chains', chains.error],
    ['Categories', categoryList.error],
    ['Asset accounts', assets.error],
    ['Revenue accounts', revenues.error],
    ['Liability accounts', liabilities.error],
    ['People', contacts.error],
    ['Refund mappings', refunds.error],
  ] as const).find(([, error]) => error);
  const loadError = failure && `${failure[0]} error: ${failure[1]?.message || 'Failed to fetch'}`;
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

  const refreshDirectories = async () => {
    await invalidateAfterAccountMutation(queryClient);
  };

  const refreshAssets = async () => {
    await Promise.all([
      invalidateAfterAssetOrSubscriptionMutation(queryClient),
      queryClient.invalidateQueries({ queryKey: queryKeys.revenueAccounts.all }),
    ]);
  };

  const refreshRefundMappings = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.liabilityAccounts.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.refundMappings.all }),
    ]);
  };

  const refundMappedLiabilityIds = useMemo(
    () => new Set(refundMappings.map((m) => m.liability_account_id)),
    [refundMappings]
  );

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
      await refreshDirectories();
    } catch (err) {
      alert(`Failed to delete chain: ${err instanceof Error ? err.message : 'Unknown error'}`);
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
            onClick={refreshDirectories}
            disabled={loading || syncing}
            className="inline-flex items-center px-3.5 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-700 bg-white hover:bg-slate-50 shadow-xs transition"
          >
            <RefreshCw className={`w-4 h-4 mr-2 ${syncing ? 'animate-spin' : ''}`} />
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
            onClick={refreshDirectories}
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
          onChanged={refreshDirectories}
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
          onSaved={refreshDirectories}
        />
      )}

      {/* Create / Edit Chain Modal */}
      {companyModalOpen && (
        <ChainFormModal
          company={editingCompany}
          allAvailableBusinessTypes={allExistingBusinessTypes}
          onClose={() => setCompanyModalOpen(false)}
          onSaved={refreshDirectories}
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

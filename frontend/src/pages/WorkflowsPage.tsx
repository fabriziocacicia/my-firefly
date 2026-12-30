import React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { invalidateAfterAssetOrSubscriptionMutation, queryKeys } from '../lib/queryKeys';
import { MealVoucherSplitterCard } from '../components/workflows/MealVoucherSplitterCard';
import { SharedSubscriptionsSection } from '../components/workflows/SharedSubscriptionsSection';

export const WorkflowsPage: React.FC = () => {
  const queryClient = useQueryClient();
  const assets = useQuery({
    queryKey: queryKeys.assetAccounts.all,
    queryFn: api.firefly.getAssetAccounts,
  });
  const assetAccounts = assets.data ?? [];
  const refreshBalances = () => invalidateAfterAssetOrSubscriptionMutation(queryClient);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6 lg:py-8">
      {/* Header */}
      <div className="pb-4 sm:pb-5 border-b border-slate-200">
        <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
          Quick Workflows & Automation
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Eliminate repetitive financial math: manage shared subscriptions with live member/credit splitting, and balance meal vouchers with card remainders.
        </p>
      </div>

      <div className="mt-8 space-y-10">
        {/* WORKFLOW 1: SHARED SUBSCRIPTIONS */}
        <SharedSubscriptionsSection
          assetAccounts={assetAccounts}
          assetAccountsLoading={assets.isPending}
          assetAccountsError={assets.error?.message ?? null}
          onMutation={refreshBalances}
        />

        {/* WORKFLOW 2: BUONI PASTO SPLITTER */}
        <MealVoucherSplitterCard
          assetAccounts={assetAccounts}
          assetAccountsLoading={assets.isPending}
          onMutation={refreshBalances}
        />
      </div>
    </div>
  );
};

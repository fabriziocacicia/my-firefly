import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, Users } from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  FireflyBillBrief,
  Person,
  SharedSubscription,
} from '../../types';
import { SharedSubscriptionCard } from './SharedSubscriptionCard';
import { SharedSubscriptionConfigModal } from './SharedSubscriptionConfigModal';
import { getErrorMessage } from './subscriptionUtils';

export interface SharedSubscriptionsSectionProps {
  assetAccounts: FireflyAssetAccount[];
}

export const SharedSubscriptionsSection: React.FC<SharedSubscriptionsSectionProps> = ({
  assetAccounts,
}) => {
  const [subscriptions, setSubscriptions] = useState<SharedSubscription[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [bills, setBills] = useState<FireflyBillBrief[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [editingSub, setEditingSub] = useState<SharedSubscription | null>(null);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    setWarningMessage(null);

    try {
      const [subsRes, peopleRes, billsRes, catsRes] = await Promise.allSettled([
        api.sharedSubscriptions.list(),
        api.people.list(),
        api.firefly.getBills(false),
        api.categories.list(),
      ]);

      if (subsRes.status === 'rejected') {
        setLoadError(getErrorMessage(subsRes.reason, 'Failed to load shared subscriptions.'));
        return;
      }

      setSubscriptions(subsRes.value);

      const warnings: string[] = [];
      if (peopleRes.status === 'fulfilled') {
        setPeople(peopleRes.value);
      } else {
        warnings.push('People list could not be loaded.');
      }
      if (billsRes.status === 'fulfilled') {
        setBills(billsRes.value);
      } else {
        warnings.push('Firefly bills list could not be loaded.');
      }
      if (catsRes.status === 'fulfilled') {
        setCategories(catsRes.value);
      }
      if (warnings.length > 0) {
        setWarningMessage(warnings.join(' '));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleSavedConfig = (updated: SharedSubscription) => {
    setSubscriptions((prev) =>
      prev.map((item) => (item.slug === updated.slug ? updated : item))
    );
  };

  return (
    <section aria-labelledby="shared-subscriptions-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 text-indigo-700">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <h2
              id="shared-subscriptions-heading"
              className="text-lg font-bold text-slate-900"
            >
              Shared Subscriptions
            </h2>
            <p className="text-xs text-slate-500">
              Configure recurring family shares, preview exact cent splits &amp; Apple credit mixing, and post cleanly to Firefly.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadData(true)}
          disabled={loading || refreshing}
          className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 inline-flex items-center space-x-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Refreshing...' : 'Refresh Balances'}</span>
        </button>
      </div>

      {warningMessage && (
        <div
          role="status"
          className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center space-x-2"
        >
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{warningMessage}</span>
        </div>
      )}

      {loading ? (
        <div className="p-8 rounded-2xl bg-white border border-slate-200 flex items-center justify-center space-x-2 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
          <span>Loading shared subscriptions...</span>
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-3"
        >
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadData(false)}
            className="px-3 py-1.5 rounded-lg bg-white border border-red-200 font-semibold hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
          {subscriptions.map((sub) => (
            <SharedSubscriptionCard
              key={sub.slug}
              subscription={sub}
              assetAccounts={assetAccounts}
              onConfigure={() => setEditingSub(sub)}
              onExecuted={() => loadData(true)}
            />
          ))}
        </div>
      )}

      {editingSub && (
        <SharedSubscriptionConfigModal
          subscription={editingSub}
          people={people}
          bills={bills}
          assetAccounts={assetAccounts}
          categories={categories}
          onClose={() => setEditingSub(null)}
          onSaved={handleSavedConfig}
        />
      )}
    </section>
  );
};

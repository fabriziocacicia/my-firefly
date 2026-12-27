import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, Users } from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  FireflyBillBrief,
  Person,
  SharedSubscription,
  SubscriptionExecuteResponse,
} from '../../types';
import { SharedSubscriptionCard } from './SharedSubscriptionCard';
import { SharedSubscriptionConfigModal } from './SharedSubscriptionConfigModal';
import { SharedSubscriptionLogModal } from './SharedSubscriptionLogModal';
import { SharedSubscriptionSuccessModal } from './SharedSubscriptionSuccessModal';
import { getErrorMessage } from './subscriptionUtils';

export interface SharedSubscriptionsSectionProps {
  assetAccounts: FireflyAssetAccount[];
  assetAccountsLoading?: boolean;
  assetAccountsError?: string | null;
  onMutation?: () => void;
}

export const SharedSubscriptionsSection: React.FC<SharedSubscriptionsSectionProps> = ({
  assetAccounts,
  assetAccountsLoading = false,
  assetAccountsError = null,
  onMutation,
}) => {
  const [subscriptions, setSubscriptions] = useState<SharedSubscription[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleLoadError, setPeopleLoadError] = useState<string | null>(null);
  const [bills, setBills] = useState<FireflyBillBrief[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [loggingSlug, setLoggingSlug] = useState<string | null>(null);
  const [lastExecution, setLastExecution] = useState<{
    slug: string;
    displayName: string;
    result: SubscriptionExecuteResponse;
  } | null>(null);
  const requestSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);

  const loadData = useCallback(async (isRefresh = false) => {
    const seq = ++requestSeqRef.current;
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    setWarningMessage(null);

    try {
      const [subsRes, peopleRes, billsRes, catsRes, tagsRes] = await Promise.allSettled([
        api.sharedSubscriptions.list(),
        api.people.list(),
        api.firefly.getBills(false),
        api.firefly.getCategories(),
        api.firefly.getTags(),
      ]);

      if (seq !== requestSeqRef.current) {
        return;
      }

      if (subsRes.status === 'rejected') {
        const message = getErrorMessage(
          subsRes.reason,
          'Failed to load shared subscriptions.'
        );
        if (isRefresh && hasLoadedOnceRef.current) {
          setWarningMessage(`Refresh failed: ${message}`);
        } else {
          setLoadError(message);
        }
        return;
      }

      hasLoadedOnceRef.current = true;
      setSubscriptions(subsRes.value);

      const warnings: string[] = [];
      if (peopleRes.status === 'fulfilled') {
        setPeople(peopleRes.value);
        setPeopleLoadError(null);
      } else {
        const msg = getErrorMessage(
          peopleRes.reason,
          'People list could not be loaded.'
        );
        setPeopleLoadError(msg);
        warnings.push('People list could not be loaded.');
      }
      if (billsRes.status === 'fulfilled') {
        setBills(billsRes.value);
      } else {
        warnings.push('Firefly bills list could not be loaded.');
      }
      if (catsRes.status === 'fulfilled') {
        setCategories(catsRes.value.map((cat) => cat.name));
      } else {
        warnings.push('Firefly categories list could not be loaded.');
      }
      if (tagsRes.status === 'fulfilled') {
        setAvailableTags(tagsRes.value.map((tag) => tag.name));
      } else {
        warnings.push('Firefly tags list could not be loaded.');
      }
      if (warnings.length > 0) {
        setWarningMessage(warnings.join(' '));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleSavedConfig = (updated: SharedSubscription) => {
    onMutation?.();
    setSubscriptions((prev) =>
      prev.map((item) => (item.slug === updated.slug ? updated : item))
    );
  };

  const editingSub =
    editingSlug !== null
      ? subscriptions.find((item) => item.slug === editingSlug) ?? null
      : null;
  const loggingSub =
    loggingSlug !== null
      ? subscriptions.find((item) => item.slug === loggingSlug) ?? null
      : null;
  const executedSub =
    lastExecution !== null
      ? subscriptions.find((item) => item.slug === lastExecution.slug) ?? null
      : null;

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
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
          {subscriptions.map((sub) => (
            <SharedSubscriptionCard
              key={sub.slug}
              subscription={sub}
              onLogPayment={() => setLoggingSlug(sub.slug)}
              onConfigure={() => setEditingSlug(sub.slug)}
            />
          ))}
        </div>
      )}

      {loggingSub && loggingSub.is_configured && (
        <SharedSubscriptionLogModal
          subscription={loggingSub}
          assetAccounts={assetAccounts}
          assetAccountsLoading={assetAccountsLoading}
          assetAccountsError={assetAccountsError}
          onClose={() => setLoggingSlug(null)}
          onExecutionSettled={onMutation}
          onConfigure={() => {
            setLoggingSlug(null);
            setEditingSlug(loggingSub.slug);
          }}
          onExecuted={(result) => {
            setLoggingSlug(null);
            setLastExecution({
              slug: loggingSub.slug,
              displayName: loggingSub.display_name,
              result,
            });
            void loadData(true);
          }}
        />
      )}

      {lastExecution && (
        <SharedSubscriptionSuccessModal
          displayName={lastExecution.displayName}
          result={lastExecution.result}
          subscription={executedSub}
          onClose={() => setLastExecution(null)}
        />
      )}

      {editingSub && (
        <SharedSubscriptionConfigModal
          subscription={editingSub}
          people={people}
          peopleLoadError={peopleLoadError}
          bills={bills}
          assetAccounts={assetAccounts}
          categories={categories}
          availableTags={availableTags}
          onClose={() => setEditingSlug(null)}
          onSaved={handleSavedConfig}
        />
      )}
    </section>
  );
};

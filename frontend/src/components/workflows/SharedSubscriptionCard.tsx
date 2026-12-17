import React from 'react';
import { Cloud, CreditCard, Music2, ReceiptText, Send, Settings, Users } from 'lucide-react';
import { SharedSubscription } from '../../types';
import { UnconfiguredSubscriptionCard } from './UnconfiguredSubscriptionCard';
import { formatCents } from './subscriptionUtils';

export interface SharedSubscriptionCardProps {
  subscription: SharedSubscription;
  onLogPayment: () => void;
  onConfigure: () => void;
}

function computeConfiguredSelfShareCents(sub: SharedSubscription): number | null {
  if (sub.total_amount_cents <= 0 || sub.self_weight < 1) {
    return null;
  }
  const totalShares =
    sub.self_weight + sub.members.reduce((sum, member) => sum + Math.max(0, member.weight), 0);
  if (totalShares <= 0) {
    return null;
  }
  const unitCeil = Math.ceil(sub.total_amount_cents / totalShares);
  const remainder = unitCeil * totalShares - sub.total_amount_cents;
  const isSelfRoundingRecipient =
    sub.default_rounding_target_person_id === null ||
    !sub.members.some((m) => m.person_id === sub.default_rounding_target_person_id && m.weight > 0);
  const selfCents = sub.self_weight * unitCeil - (isSelfRoundingRecipient ? remainder : 0);
  return selfCents > 0 ? selfCents : null;
}

export const SharedSubscriptionCard: React.FC<SharedSubscriptionCardProps> = ({
  subscription,
  onLogPayment,
  onConfigure,
}) => {
  if (!subscription.is_configured) {
    return (
      <UnconfiguredSubscriptionCard
        subscription={subscription}
        onConfigure={onConfigure}
      />
    );
  }

  const isSpotify = subscription.slug === 'spotify';
  const iconBgClass = isSpotify
    ? 'bg-emerald-50 text-emerald-700'
    : 'bg-sky-50 text-sky-700';
  const ServiceIcon = isSpotify ? Music2 : Cloud;
  const totalPeople = 1 + subscription.members.length;
  const selfShareCents = computeConfiguredSelfShareCents(subscription);
  const hasMixedCreditConfigured =
    subscription.supports_mixed_credit && subscription.credit_asset_account_id !== null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between gap-4">
      <div className="space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center space-x-3 min-w-0">
            <div className={`p-2.5 rounded-xl shrink-0 ${iconBgClass}`}>
              <ServiceIcon className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-900">
                  {subscription.display_name}
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-xs font-bold tabular-nums">
                  {formatCents(subscription.total_amount_cents)} / mo
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {subscription.personal_expense_account_name || 'Personal expense account'}
                {subscription.bill_name ? ` • Bill: ${subscription.bill_name}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onConfigure}
            aria-label={`Configure ${subscription.display_name}`}
            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-700 font-medium tabular-nums">
            <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
            <span>
              {totalPeople} {totalPeople === 1 ? 'person' : 'people'}
              {selfShareCents !== null ? ` • You ${formatCents(selfShareCents)}` : ''}
              {subscription.members.length > 0
                ? ` + ${subscription.members.length} shared`
                : ''}
            </span>
          </span>

          {subscription.last_fallback_asset_account_name && (
            <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200/80 text-slate-700 font-medium">
              <CreditCard className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>{subscription.last_fallback_asset_account_name}</span>
            </span>
          )}

          {subscription.bill_name && (
            <span className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg bg-emerald-50/70 border border-emerald-200/80 text-emerald-800 text-[11px] font-medium">
              <ReceiptText className="w-3 h-3 shrink-0" />
              <span>{subscription.bill_name}</span>
            </span>
          )}
        </div>

        {hasMixedCreditConfigured && (
          <div className="px-3 py-2 rounded-xl bg-sky-50/70 border border-sky-200/80 flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-sky-900 truncate">
              {subscription.credit_asset_account_name || 'Credit account'}
            </span>
            <span className="font-semibold text-sky-800 tabular-nums shrink-0">
              {subscription.live_credit_balance_cents !== null
                ? `Live balance: ${formatCents(Math.max(0, subscription.live_credit_balance_cents))}`
                : 'Balance unavailable'}
            </span>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onLogPayment}
        className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm transition inline-flex items-center justify-center space-x-1.5"
      >
        <Send className="w-3.5 h-3.5" />
        <span>Log {subscription.display_name} Payment</span>
      </button>
    </div>
  );
};

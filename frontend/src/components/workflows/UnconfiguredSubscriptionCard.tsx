import React from 'react';
import { Cloud, Music2, Settings } from 'lucide-react';
import { SharedSubscription } from '../../types';

export interface UnconfiguredSubscriptionCardProps {
  subscription: SharedSubscription;
  onConfigure: () => void;
}

export const UnconfiguredSubscriptionCard: React.FC<UnconfiguredSubscriptionCardProps> = ({
  subscription,
  onConfigure,
}) => {
  const isSpotify = subscription.slug === 'spotify';
  const iconBgClass = isSpotify
    ? 'bg-emerald-50 text-emerald-700'
    : 'bg-sky-50 text-sky-700';
  const ServiceIcon = isSpotify ? Music2 : Cloud;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col justify-between space-y-4">
      <div>
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center space-x-3">
            <div className={`p-2.5 rounded-xl ${iconBgClass}`}>
              <ServiceIcon className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="text-base font-bold text-slate-900">
                  {subscription.display_name}
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-semibold">
                  Not configured
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure amounts, accounts, and shared family members to enable 1-click entry.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onConfigure}
            aria-label={`Configure ${subscription.display_name}`}
            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>

        {subscription.missing_config_reasons.length > 0 && (
          <ul className="mt-4 space-y-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3.5 list-disc pl-6">
            {subscription.missing_config_reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </div>

      <button
        type="button"
        onClick={onConfigure}
        className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm transition inline-flex items-center justify-center space-x-1.5"
      >
        <Settings className="w-4 h-4" />
        <span>Configure {subscription.display_name}</span>
      </button>
    </div>
  );
};

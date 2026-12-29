import React from 'react';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import { SharedSubscriptionMember } from '../../types';
import { formatCentsInput } from './subscriptionUtils';

export interface MonthlyOverridesPanelProps {
  slug: string;
  totalAmountCents: number;
  selfWeight: number;
  members: SharedSubscriptionMember[];
  isOpen: boolean;
  hasActiveOverrides: boolean;
  overrideTotalInput: string;
  overrideSelfWeightInput: string;
  memberWeightOverrides: Record<number, string>;
  onToggleOpen: () => void;
  onReset: () => void;
  onOverrideTotalChange: (val: string) => void;
  onOverrideSelfWeightChange: (val: string) => void;
  onOverrideMemberWeightChange: (personId: number, val: string) => void;
}

export const MonthlyOverridesPanel: React.FC<MonthlyOverridesPanelProps> = ({
  slug,
  totalAmountCents,
  selfWeight,
  members,
  isOpen,
  hasActiveOverrides,
  overrideTotalInput,
  overrideSelfWeightInput,
  memberWeightOverrides,
  onToggleOpen,
  onReset,
  onOverrideTotalChange,
  onOverrideSelfWeightChange,
  onOverrideMemberWeightChange,
}) => (
  <div className="border border-slate-200 rounded-xl overflow-hidden">
    <div className="px-3.5 py-2.5 bg-slate-50 flex items-center justify-between">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={onToggleOpen}
        className="flex items-center space-x-2 text-xs font-semibold text-slate-700 hover:text-slate-900"
      >
        <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
        <span>This month only</span>
        {hasActiveOverrides && (
          <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px] font-bold">
            Modified
          </span>
        )}
        {isOpen ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
        )}
      </button>
      {hasActiveOverrides && (
        <button
          type="button"
          onClick={onReset}
          className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"
        >
          Reset overrides
        </button>
      )}
    </div>

    {isOpen && (
      <div className="p-3.5 border-t border-slate-200 space-y-3 bg-white">
        <p className="text-[11px] text-slate-500">
          Temporary adjustments apply only to this posting and never change saved defaults.
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor={`${slug}-override-total`}
              className="block text-[11px] font-semibold text-slate-700 mb-1"
            >
              Temporary Total (€)
            </label>
            <input
              id={`${slug}-override-total`}
              type="text"
              inputMode="decimal"
              placeholder={formatCentsInput(totalAmountCents)}
              value={overrideTotalInput}
              onChange={(e) => onOverrideTotalChange(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            />
          </div>
          <div>
            <label
              htmlFor={`${slug}-override-self-weight`}
              className="block text-[11px] font-semibold text-slate-700 mb-1"
            >
              Your Shares (0 = skip)
            </label>
            <input
              id={`${slug}-override-self-weight`}
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              placeholder={String(selfWeight)}
              value={overrideSelfWeightInput}
              onChange={(e) => onOverrideSelfWeightChange(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs tabular-nums"
            />
          </div>
        </div>

        {members.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-600">
              Member Shares (0 = skip this month)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {members.map((member) => (
                <div
                  key={member.person_id}
                  className="flex items-center justify-between space-x-2 px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200"
                >
                  <label
                    htmlFor={`${slug}-override-member-${member.person_id}`}
                    className="text-xs text-slate-700 truncate"
                  >
                    {member.display_name}
                  </label>
                  <input
                    id={`${slug}-override-member-${member.person_id}`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    step={1}
                    placeholder={String(member.weight)}
                    value={memberWeightOverrides[member.person_id] ?? ''}
                    onChange={(e) =>
                      onOverrideMemberWeightChange(member.person_id, e.target.value)
                    }
                    aria-label={`Monthly shares for ${member.display_name}`}
                    className="w-16 px-2 py-1 border border-slate-300 bg-white rounded-md text-xs text-center tabular-nums"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    )}
  </div>
);

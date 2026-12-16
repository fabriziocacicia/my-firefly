import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Pin, Search, Users, X } from 'lucide-react';
import { Person } from '../../types';
import { formatCents, getPersonLiabilityForCurrency } from './subscriptionUtils';

export interface SharedMembersPickerProps {
  people: Person[];
  currencyCode: string;
  personalExpenseAccountName?: string;
  maxParticipants?: number | null;
  memberWeights: Record<number, string>;
  totalAmountCents: number | null;
  selfWeight: number;
  defaultRoundingTargetPersonId: number | null;
  onToggleMember: (person: Person, checked: boolean) => void;
  onChangeWeight: (personId: number, weightValue: string) => void;
}

function computeShareCents(
  weight: number,
  totalAmountCents: number | null,
  totalWeight: number,
  isDefaultRoundingRecipient: boolean,
  totalRemainderCents: number
): number | null {
  if (!totalAmountCents || totalAmountCents <= 0 || totalWeight <= 0 || weight <= 0) {
    return null;
  }
  const unitCeil = Math.ceil(totalAmountCents / totalWeight);
  let share = weight * unitCeil;
  if (isDefaultRoundingRecipient) {
    share -= totalRemainderCents;
  }
  return share > 0 ? share : null;
}

export const SharedMembersPicker: React.FC<SharedMembersPickerProps> = ({
  people,
  currencyCode,
  personalExpenseAccountName = '',
  maxParticipants = null,
  memberWeights,
  totalAmountCents,
  selfWeight,
  defaultRoundingTargetPersonId,
  onToggleMember,
  onChangeWeight,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  const selectedPeople = people.filter((person) => memberWeights[person.id] !== undefined);
  const unselectedPeople = people.filter((person) => memberWeights[person.id] === undefined);

  const safeSelfWeight = Number.isInteger(selfWeight) && selfWeight >= 1 ? selfWeight : 1;
  const totalSelectedMemberWeight = selectedPeople.reduce((acc, person) => {
    const parsed = Number(memberWeights[person.id]);
    return acc + (Number.isInteger(parsed) && parsed >= 1 ? parsed : 1);
  }, 0);
  const totalShares = safeSelfWeight + totalSelectedMemberWeight;
  const totalPeople = 1 + selectedPeople.length;
  const maxSharedMembers =
    maxParticipants !== null && maxParticipants !== undefined && maxParticipants >= 1
      ? maxParticipants - 1
      : null;
  const isAtParticipantLimit =
    maxParticipants !== null && maxParticipants !== undefined && totalPeople >= maxParticipants;
  const spotsRemaining =
    maxParticipants !== null && maxParticipants !== undefined
      ? Math.max(0, maxParticipants - totalPeople)
      : null;
  const unitCeil =
    totalAmountCents && totalAmountCents > 0 && totalShares > 0
      ? Math.ceil(totalAmountCents / totalShares)
      : 0;
  const totalRemainderCents =
    totalAmountCents && totalAmountCents > 0 ? unitCeil * totalShares - totalAmountCents : 0;

  const isSelfRoundingRecipient = defaultRoundingTargetPersonId === null;
  const selfShareCents = computeShareCents(
    safeSelfWeight,
    totalAmountCents,
    totalShares,
    isSelfRoundingRecipient,
    totalRemainderCents
  );
  const showSelfRoundingDiscount =
    isSelfRoundingRecipient && totalRemainderCents > 0 && selfShareCents !== null;

  const trimmedQuery = searchQuery.trim();
  const queryLower = trimmedQuery.toLowerCase();

  const matchesSearch = (person: Person): boolean => {
    if (!queryLower) return true;
    const liability = getPersonLiabilityForCurrency(person, currencyCode);
    const iouLabel = liability
      ? liability.account_name || `#${liability.firefly_account_id}`
      : '';
    return (
      person.display_name.toLowerCase().includes(queryLower) ||
      iouLabel.toLowerCase().includes(queryLower)
    );
  };

  const filteredUnselected = unselectedPeople.filter(matchesSearch);
  const availableMatches = filteredUnselected.filter((person) => {
    const liability = getPersonLiabilityForCurrency(person, currencyCode);
    return liability !== null && liability.active !== false;
  });
  const unavailableMatches = filteredUnselected.filter((person) => {
    const liability = getPersonLiabilityForCurrency(person, currencyCode);
    return liability === null || liability.active === false;
  });

  return (
    <div className="space-y-3">
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center space-x-1.5 rounded-full px-2.5 py-1 text-xs font-bold text-white tabular-nums ${
              isAtParticipantLimit ? 'bg-amber-600' : 'bg-indigo-600'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              {maxParticipants !== null && maxParticipants !== undefined
                ? `${totalPeople} / ${maxParticipants} people`
                : `${totalPeople} ${totalPeople === 1 ? 'person' : 'people'} total`}
            </span>
          </span>
          <span className="text-xs font-medium text-slate-700">
            You + {selectedPeople.length} shared
          </span>
          {maxParticipants !== null && maxParticipants !== undefined && (
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-md tabular-nums ${
                isAtParticipantLimit
                  ? 'bg-amber-100 text-amber-800'
                  : 'text-slate-500 bg-slate-100'
              }`}
            >
              {isAtParticipantLimit
                ? `Max ${maxParticipants} reached`
                : `${spotsRemaining} ${spotsRemaining === 1 ? 'spot' : 'spots'} left`}
            </span>
          )}
        </div>
        <span className="text-xs font-semibold text-slate-700 tabular-nums">
          {totalShares} {totalShares === 1 ? 'share' : 'shares'}
          {unitCeil > 0 ? ` • ~${formatCents(unitCeil)} / share` : ''}
        </span>
      </div>

      {/* Pinned Participants (You + Selected Co-Subscribers) */}
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 overflow-hidden">
        <div className="px-3 py-1.5 bg-indigo-50/90 border-b border-indigo-200/80 flex items-center justify-between text-[11px] font-semibold text-indigo-900">
          <span className="inline-flex items-center space-x-1.5">
            <Pin className="w-3 h-3 text-indigo-600" />
            <span>Participants (You + {selectedPeople.length} selected) — pinned</span>
          </span>
          {totalAmountCents !== null && totalAmountCents > 0 && (
            <span className="text-indigo-700 font-medium">Exact split preview</span>
          )}
        </div>

        <div className="divide-y divide-indigo-100 bg-white/80 max-h-56 overflow-y-auto">
          {/* Pinned Personal Row ("You") */}
          <div
            data-testid="self-share-preview"
            className="px-3 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 bg-indigo-50/35"
          >
            <div className="flex items-start space-x-2.5 min-w-0 flex-1">
              <span className="mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-600 text-[10px] font-bold uppercase tracking-wide text-white shrink-0">
                You
              </span>
              <span className="min-w-0 block">
                <span className="block text-xs font-semibold text-slate-900 truncate">
                  Your Personal Share
                </span>
                <span className="block text-[11px] text-slate-600 truncate">
                  → {personalExpenseAccountName.trim() || 'Personal expense account'}
                </span>
              </span>
            </div>

            <div className="flex items-center space-x-2 shrink-0">
              <span className="px-2 py-0.5 rounded-md border border-indigo-200 bg-white text-[11px] font-semibold text-indigo-800 tabular-nums">
                {safeSelfWeight}x {safeSelfWeight === 1 ? 'share' : 'shares'}
              </span>
              {showSelfRoundingDiscount && (
                <span
                  title="Receives remainder rounding adjustment"
                  className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold tabular-nums"
                >
                  -{formatCents(totalRemainderCents)}
                </span>
              )}
              {selfShareCents !== null && (
                <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[11px] font-bold tabular-nums min-w-[4.25rem] text-right">
                  {formatCents(selfShareCents)}
                </span>
              )}
            </div>
          </div>

          {selectedPeople.map((person) => {
            const liability = getPersonLiabilityForCurrency(person, currencyCode);
            const hasValidLiability = liability !== null && liability.active !== false;
            const parsedWeight = Number(memberWeights[person.id]);
            const isMemberRoundingRecipient = defaultRoundingTargetPersonId === person.id;
            const estimatedCents = computeShareCents(
              Number.isInteger(parsedWeight) && parsedWeight >= 1 ? parsedWeight : 0,
              totalAmountCents,
              totalShares,
              isMemberRoundingRecipient,
              totalRemainderCents
            );
            const showMemberRoundingDiscount =
              isMemberRoundingRecipient && totalRemainderCents > 0 && estimatedCents !== null;

            return (
              <div
                key={person.id}
                data-testid={`member-share-preview-${person.id}`}
                className="px-3 py-2 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5"
              >
                <label className="flex items-start space-x-2.5 flex-1 min-w-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={true}
                    onChange={(e) => onToggleMember(person, e.target.checked)}
                    aria-label={`Include ${person.display_name}`}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span className="min-w-0 block">
                    <span className="block text-xs font-semibold text-slate-900 truncate">
                      {person.display_name}
                    </span>
                    {hasValidLiability ? (
                      <span className="block text-[11px] text-emerald-700 truncate">
                        IOU: {liability.account_name || `#${liability.firefly_account_id}`}
                      </span>
                    ) : (
                      <span className="inline-flex items-center space-x-1 text-[11px] text-amber-800">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>
                          Inactive or missing {currencyCode} IOU — uncheck or fix in People
                        </span>
                      </span>
                    )}
                  </span>
                </label>

                <div className="flex items-center space-x-2 shrink-0">
                  <label
                    htmlFor={`member-weight-${person.id}`}
                    className="text-[11px] text-slate-600"
                  >
                    Shares
                  </label>
                  <input
                    id={`member-weight-${person.id}`}
                    type="number"
                    min={1}
                    step={1}
                    value={memberWeights[person.id]}
                    onChange={(e) => onChangeWeight(person.id, e.target.value)}
                    aria-label={`Shares for ${person.display_name}`}
                    className="w-16 px-2 py-1 border border-slate-300 bg-white rounded-md text-xs text-center font-semibold focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  {showMemberRoundingDiscount && (
                    <span
                      title="Receives remainder rounding adjustment"
                      className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold tabular-nums"
                    >
                      -{formatCents(totalRemainderCents)}
                    </span>
                  )}
                  {estimatedCents !== null && (
                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[11px] font-semibold tabular-nums min-w-[4.25rem] text-right">
                      {formatCents(estimatedCents)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleMember(person, false)}
                    aria-label={`Remove ${person.display_name}`}
                    className="p-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {people.length === 0 ? (
        <div
          role="status"
          className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600"
        >
          No people found yet. Create people and link their {currencyCode} IOU liability
          accounts in <strong>Accounts &amp; Chains → People</strong>.
        </div>
      ) : (
        <div className="space-y-3">
          {/* Filter & Unselected People Directory */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
              <input
                id="sub-config-member-filter"
                type="text"
                aria-label="Filter shared members by name or IOU account"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchQuery) {
                    e.preventDefault();
                    e.nativeEvent.preventDefault?.();
                    setSearchQuery('');
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                  }
                }}
                placeholder="Search people or IOU accounts to add..."
                className="w-full pl-8 pr-8 py-1.5 border border-slate-300 bg-white rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear member filter"
                  className="absolute right-2 top-1.5 p-0.5 text-slate-400 hover:text-slate-600 rounded"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {trimmedQuery && (
              <div className="text-[11px] text-slate-500">
                Showing {filteredUnselected.length} available match
                {filteredUnselected.length === 1 ? '' : 'es'} ({selectedPeople.length} selected)
              </div>
            )}

            {unselectedPeople.length === 0 ? (
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>All people from your directory are already selected above.</span>
              </div>
            ) : filteredUnselected.length === 0 ? (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center justify-between gap-2">
                <span>No other people match &quot;{trimmedQuery}&quot;.</span>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-indigo-600 hover:text-indigo-800 font-semibold shrink-0"
                >
                  Clear filter
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {isAtParticipantLimit && availableMatches.length > 0 && (
                  <div
                    role="status"
                    className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-start space-x-2"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Maximum of {maxParticipants} participants reached (You + {maxSharedMembers}{' '}
                      shared). Uncheck a selected member above to add someone else.
                    </span>
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-48 overflow-y-auto bg-white">
                  {availableMatches.map((person) => {
                    const liability = getPersonLiabilityForCurrency(person, currencyCode);
                    return (
                      <label
                        key={person.id}
                        className={`px-3 py-2 flex items-start space-x-2.5 transition ${
                          isAtParticipantLimit
                            ? 'opacity-60 cursor-not-allowed bg-slate-50/40'
                            : 'cursor-pointer hover:bg-slate-50/80'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={false}
                          disabled={isAtParticipantLimit}
                          onChange={(e) => onToggleMember(person, e.target.checked)}
                          aria-label={`Include ${person.display_name}`}
                          className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
                        />
                        <span className="min-w-0 block">
                          <span className="block text-xs font-semibold text-slate-800 truncate">
                            {person.display_name}
                          </span>
                          <span className="block text-[11px] text-emerald-700 truncate">
                            IOU:{' '}
                            {liability?.account_name ||
                              (liability ? `#${liability.firefly_account_id}` : '')}
                          </span>
                        </span>
                      </label>
                    );
                  })}

                {unavailableMatches.length > 0 && (
                  <div className="px-3 py-1.5 bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                    Missing or Inactive {currencyCode} IOU
                  </div>
                )}

                {unavailableMatches.map((person) => {
                  const liability = getPersonLiabilityForCurrency(person, currencyCode);
                  return (
                    <label
                      key={person.id}
                      className="px-3 py-2 flex items-start space-x-2.5 opacity-75 bg-slate-50/40 cursor-not-allowed"
                    >
                      <input
                        type="checkbox"
                        checked={false}
                        disabled={true}
                        onChange={() => undefined}
                        aria-label={`Include ${person.display_name}`}
                        className="mt-0.5 rounded border-slate-300 text-slate-400"
                      />
                      <span className="min-w-0 block">
                        <span className="block text-xs font-semibold text-slate-700 truncate">
                          {person.display_name}
                        </span>
                        <span className="inline-flex items-center space-x-1 text-[11px] text-amber-800">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>
                            {liability
                              ? `Inactive ${currencyCode} IOU — update in Accounts & Chains → People`
                              : `No ${currencyCode} IOU linked — configure in Accounts & Chains → People`}
                          </span>
                        </span>
                      </span>
                    </label>
                  );
                })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

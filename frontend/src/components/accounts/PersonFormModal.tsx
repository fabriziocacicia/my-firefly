import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Plus, Trash2, Users, X } from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyExpenseAccount,
  FireflyLiabilityAccount,
  FireflyRevenueAccount,
  Person,
  PersonAccountLink,
  PersonAccountType,
} from '../../types';

interface PersonFormModalProps {
  person: Person | null;
  expenseAccounts: FireflyExpenseAccount[];
  liabilityAccounts: FireflyLiabilityAccount[];
  revenueAccounts: FireflyRevenueAccount[];
  refundMappedLiabilityIds: Set<number>;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

interface CandidateAccount {
  id: number;
  name: string;
  currency: string;
}

const TYPE_SECTIONS: ReadonlyArray<{
  type: PersonAccountType;
  label: string;
  badgeClass: string;
  emptyText: string;
  placeholder: string;
}> = [
  {
    type: 'expense',
    label: 'Expense Accounts',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    emptyText: 'No expense accounts linked yet.',
    placeholder: 'Select expense account...',
  },
  {
    type: 'liability',
    label: 'IOU Liability Accounts',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    emptyText: 'No IOU liability accounts linked yet.',
    placeholder: 'Select IOU liability account...',
  },
  {
    type: 'revenue',
    label: 'Margins Revenue Accounts',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    emptyText: 'No Margins revenue accounts linked yet.',
    placeholder: 'Select Margins revenue account...',
  },
];

type BusyAction =
  | { kind: 'saving' }
  | { kind: 'linking' | 'unlinking'; type: PersonAccountType }
  | null;

function normCurrency(raw?: string | null): string {
  const cleaned = raw?.trim().toUpperCase();
  return cleaned || 'EUR';
}

export const PersonFormModal: React.FC<PersonFormModalProps> = ({
  person,
  expenseAccounts,
  liabilityAccounts,
  revenueAccounts,
  refundMappedLiabilityIds,
  onClose,
  onSaved,
}) => {
  const [currentPerson, setCurrentPerson] = useState<Person | null>(person);
  const [displayName, setDisplayName] = useState(person?.display_name ?? '');
  const [notes, setNotes] = useState(person?.notes ?? '');
  const [pendingLinks, setPendingLinks] = useState<PersonAccountLink[]>([]);
  const [selectedByType, setSelectedByType] = useState<Record<PersonAccountType, string>>({
    expense: '',
    liability: '',
    revenue: '',
  });
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);

  const isAnyBusy = busyAction !== null;

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isAnyBusy) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isAnyBusy, onClose]);

  const displayedLinks = currentPerson ? currentPerson.accounts : pendingLinks;

  const occupiedSlots = useMemo(() => {
    const set = new Set<string>();
    for (const link of displayedLinks) {
      set.add(`${link.account_type}:${normCurrency(link.currency_code)}`);
    }
    return set;
  }, [displayedLinks]);

  const linkedAccountIds = useMemo(
    () => new Set(displayedLinks.map((link) => link.firefly_account_id)),
    [displayedLinks]
  );

  const candidatesByType = useMemo<Record<PersonAccountType, CandidateAccount[]>>(() => {
    const ownerId = currentPerson?.id ?? null;

    const expenseCandidates = expenseAccounts
      .filter(
        (acc) =>
          acc.active &&
          !linkedAccountIds.has(acc.id) &&
          (acc.person_id == null || acc.person_id === ownerId)
      )
      .map((acc) => ({
        id: acc.id,
        name: acc.name,
        currency: normCurrency(acc.currency_code),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const liabilityCandidates = liabilityAccounts
      .filter(
        (acc) =>
          acc.active &&
          !linkedAccountIds.has(acc.id) &&
          !refundMappedLiabilityIds.has(acc.id) &&
          (acc.liability_type ?? '').toLowerCase() !== 'loan' &&
          (acc.person_id == null || acc.person_id === ownerId)
      )
      .map((acc) => ({
        id: acc.id,
        name: acc.name,
        currency: normCurrency(acc.currency_code),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const revenueCandidates = revenueAccounts
      .filter(
        (acc) =>
          acc.active !== false &&
          !linkedAccountIds.has(acc.id) &&
          (acc.person_id == null || acc.person_id === ownerId)
      )
      .map((acc) => ({
        id: acc.id,
        name: acc.name,
        currency: normCurrency(acc.currency_code),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      expense: expenseCandidates,
      liability: liabilityCandidates,
      revenue: revenueCandidates,
    };
  }, [
    currentPerson?.id,
    expenseAccounts,
    liabilityAccounts,
    revenueAccounts,
    linkedAccountIds,
    refundMappedLiabilityIds,
  ]);

  const handleAddAccount = async (accountType: PersonAccountType) => {
    const rawId = selectedByType[accountType];
    const accountId = Number(rawId);
    if (!rawId || Number.isNaN(accountId)) return;

    const candidate = candidatesByType[accountType].find((c) => c.id === accountId);
    if (!candidate) return;

    const slotKey = `${accountType}:${candidate.currency}`;
    if (occupiedSlots.has(slotKey)) {
      setError(`This person already has a ${accountType} account for ${candidate.currency}.`);
      return;
    }

    setError(null);
    if (!currentPerson) {
      setPendingLinks((prev) => [
        ...prev,
        {
          firefly_account_id: candidate.id,
          account_type: accountType,
          currency_code: candidate.currency,
          account_name: candidate.name,
          active: true,
          current_balance: null,
          created_at: new Date().toISOString(),
        },
      ]);
      setSelectedByType((prev) => ({ ...prev, [accountType]: '' }));
      return;
    }

    setBusyAction({ kind: 'linking', type: accountType });
    try {
      const updated = await api.people.addAccount(currentPerson.id, {
        firefly_account_id: accountId,
        account_type: accountType,
      });
      setCurrentPerson(updated);
      setSelectedByType((prev) => ({ ...prev, [accountType]: '' }));
      await onSaved();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to link account');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveAccount = async (link: PersonAccountLink) => {
    if (isAnyBusy) return;
    setError(null);
    if (!currentPerson) {
      setPendingLinks((prev) =>
        prev.filter((item) => item.firefly_account_id !== link.firefly_account_id)
      );
      return;
    }

    setBusyAction({ kind: 'unlinking', type: link.account_type });
    try {
      await api.people.removeAccount(currentPerson.id, link.firefly_account_id);
      setCurrentPerson((prev) =>
        prev
          ? {
              ...prev,
              accounts: prev.accounts.filter(
                (item) => item.firefly_account_id !== link.firefly_account_id
              ),
            }
          : prev
      );
      await onSaved();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to unlink account');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAnyBusy) return;
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError('Display name is required.');
      return;
    }

    setBusyAction({ kind: 'saving' });
    setError(null);
    try {
      const trimmedNotes = notes.trim() || null;
      if (currentPerson) {
        await api.people.update(currentPerson.id, {
          display_name: trimmedName,
          notes: trimmedNotes,
        });
      } else {
        await api.people.create({
          display_name: trimmedName,
          notes: trimmedNotes,
          accounts: pendingLinks.map((link) => ({
            firefly_account_id: link.firefly_account_id,
            account_type: link.account_type,
          })),
        });
      }
      await onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save person');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-100"
      role="dialog"
      aria-modal="true"
      aria-labelledby="person-form-title"
    >
      <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-xl border border-slate-200">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-50 text-indigo-600">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 id="person-form-title" className="text-lg font-bold text-slate-900">
                {currentPerson ? `Edit Person: ${currentPerson.display_name}` : 'New Person'}
              </h2>
              <p className="text-xs text-slate-500">
                Link up to one Expense, IOU Liability, and Margins Revenue account per currency.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isAnyBusy}
            onClick={onClose}
            aria-label="Close modal"
            className="text-slate-400 hover:text-slate-600 disabled:opacity-50 p-1 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-1.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="person-display-name"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Display Name *
              </label>
              <input
                id="person-display-name"
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Martina Puccio, Enrico Casella"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label
                htmlFor="person-notes"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Notes (Optional)
              </label>
              <input
                id="person-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional note..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="space-y-4 pt-2 border-t border-slate-100">
            {TYPE_SECTIONS.map((section) => {
              const sectionLinks = displayedLinks.filter(
                (link) => link.account_type === section.type
              );
              const candidates = candidatesByType[section.type];
              const isLinkingThisSection =
                busyAction?.kind === 'linking' && busyAction.type === section.type;

              return (
                <section
                  key={section.type}
                  aria-label={section.label}
                  className="rounded-xl border border-slate-200 p-3.5 bg-slate-50/50 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                      {section.label}
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      {sectionLinks.length} linked
                    </span>
                  </div>

                  {sectionLinks.length === 0 ? (
                    <p className="text-xs text-slate-400 italic">{section.emptyText}</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {sectionLinks.map((link) => (
                        <span
                          key={link.firefly_account_id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium bg-white ${section.badgeClass}`}
                        >
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[10px] font-bold">
                            {link.currency_code}
                          </span>
                          <span>
                            {link.account_name ?? `Account #${link.firefly_account_id}`}
                          </span>
                          {link.active === false && (
                            <span className="text-[10px] font-semibold px-1 py-0.5 rounded bg-amber-100 text-amber-800">
                              Inactive
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={isAnyBusy}
                            onClick={() => handleRemoveAccount(link)}
                            aria-label={`Unlink ${link.account_name ?? link.firefly_account_id}`}
                            className="ml-1 text-slate-400 hover:text-red-600 disabled:opacity-50 cursor-pointer"
                            title="Unlink account"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <select
                      aria-label={`Choose ${section.label}`}
                      value={selectedByType[section.type]}
                      onChange={(e) =>
                        setSelectedByType((prev) => ({
                          ...prev,
                          [section.type]: e.target.value,
                        }))
                      }
                      disabled={isAnyBusy}
                      className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">{section.placeholder}</option>
                      {candidates.map((cand) => {
                        const slotOccupied = occupiedSlots.has(
                          `${section.type}:${cand.currency}`
                        );
                        return (
                          <option
                            key={cand.id}
                            value={cand.id}
                            disabled={slotOccupied}
                          >
                            {cand.name} ({cand.currency})
                            {slotOccupied ? ` — ${cand.currency} slot assigned` : ''}
                          </option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      disabled={isAnyBusy || !selectedByType[section.type]}
                      onClick={() => handleAddAccount(section.type)}
                      aria-label={`Link ${section.label}`}
                      className="inline-flex items-center px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 text-slate-700 rounded-lg text-xs font-semibold transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" />
                      {isLinkingThisSection ? 'Linking...' : 'Link'}
                    </button>
                  </div>
                </section>
              );
            })}
          </div>

          <div className="pt-3 border-t border-slate-100 flex justify-end space-x-2">
            <button
              type="button"
              disabled={isAnyBusy}
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isAnyBusy}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold shadow-xs transition cursor-pointer"
            >
              {busyAction?.kind === 'saving'
                ? 'Saving...'
                : currentPerson
                ? 'Update Person'
                : 'Create Person'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

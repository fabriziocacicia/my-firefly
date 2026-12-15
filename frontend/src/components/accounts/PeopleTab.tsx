import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Edit2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
  Users,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyExpenseAccount,
  FireflyLiabilityAccount,
  FireflyRevenueAccount,
  Person,
  PersonAccountType,
} from '../../types';
import { PersonFormModal } from './PersonFormModal';
import { SmartSuggestPeopleModal } from './SmartSuggestPeopleModal';

interface PeopleTabProps {
  people: Person[];
  loading: boolean;
  expenseAccounts: FireflyExpenseAccount[];
  liabilityAccounts: FireflyLiabilityAccount[];
  revenueAccounts: FireflyRevenueAccount[];
  refundMappedLiabilityIds: Set<number>;
  onChanged: () => Promise<void>;
  onOpenSmartSuggest?: () => void;
}

const ACCOUNT_TYPE_META: Record<
  PersonAccountType,
  { label: string; chipClass: string }
> = {
  expense: {
    label: 'Expense',
    chipClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  liability: {
    label: 'IOU',
    chipClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  revenue: {
    label: 'Margins',
    chipClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

export const PeopleTab: React.FC<PeopleTabProps> = ({
  people,
  loading,
  expenseAccounts,
  liabilityAccounts,
  revenueAccounts,
  refundMappedLiabilityIds,
  onChanged,
  onOpenSmartSuggest,
}) => {
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [smartSuggestOpen, setSmartSuggestOpen] = useState(false);
  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [deletingPerson, setDeletingPerson] = useState<Person | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return people;
    return people.filter((person) => {
      if (person.display_name.toLowerCase().includes(q)) return true;
      if (person.notes && person.notes.toLowerCase().includes(q)) return true;
      return person.accounts.some(
        (acc) =>
          (acc.account_name && acc.account_name.toLowerCase().includes(q)) ||
          acc.currency_code.toLowerCase().includes(q)
      );
    });
  }, [people, search]);

  const hasUnenriched = useMemo(
    () => people.some((person) => !person.firefly_enriched),
    [people]
  );

  const openCreateModal = () => {
    setEditingPerson(null);
    setModalOpen(true);
  };

  const openEditModal = (person: Person) => {
    setEditingPerson(person);
    setModalOpen(true);
  };

  useEffect(() => {
    if (!deletingPerson) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleteBusy) setDeletingPerson(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [deletingPerson, deleteBusy]);

  const handleConfirmDelete = async () => {
    if (!deletingPerson) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.people.delete(deletingPerson.id);
      await onChanged();
      setDeletingPerson(null);
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete person');
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">People</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Link Firefly III Expense, IOU Liability, and Margins Revenue accounts to a person
            across currencies. Firefly III remains the source of truth.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              onOpenSmartSuggest ? onOpenSmartSuggest() : setSmartSuggestOpen(true)
            }
            className="inline-flex items-center px-3.5 py-2 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-semibold transition cursor-pointer"
          >
            <Sparkles className="w-4 h-4 mr-1.5" />
            Smart Suggest
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold shadow-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            New Person
          </button>
        </div>
      </div>

      {hasUnenriched && (
        <div
          role="status"
          className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            Firefly III could not be reached for live enrichment. Showing stored local account
            IDs and currencies.
          </span>
        </div>
      )}

      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          aria-label="Search people"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search people by name, account, or currency..."
          className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
      </div>

      {loading && people.length === 0 ? (
        <div className="py-16 text-center text-slate-400 text-sm">Loading people...</div>
      ) : filteredPeople.length === 0 ? (
        <div className="py-16 text-center text-slate-400 text-sm bg-white border border-slate-200 rounded-xl">
          {people.length === 0
            ? 'No people created yet. Use "New Person" or "Smart Suggest" to link Firefly accounts.'
            : 'No people match your search.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredPeople.map((person) => (
            <article
              key={person.id}
              className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs hover:border-slate-300 transition flex flex-col justify-between space-y-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="p-2.5 rounded-lg bg-slate-100 text-slate-700 shrink-0">
                      <User className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-sm text-slate-900 truncate">
                        {person.display_name}
                      </h3>
                      <span className="text-[11px] text-slate-500">
                        {person.accounts.length}{' '}
                        {person.accounts.length === 1 ? 'linked account' : 'linked accounts'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditModal(person)}
                      aria-label={`Edit ${person.display_name}`}
                      className="p-1.5 text-slate-400 hover:text-slate-600 rounded-md hover:bg-slate-100 transition cursor-pointer"
                      title="Edit Person"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeletingPerson(person);
                      }}
                      aria-label={`Delete ${person.display_name}`}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 transition cursor-pointer"
                      title="Delete Person"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {person.notes && (
                  <p className="mt-3 text-xs text-slate-500 line-clamp-2 bg-slate-50 p-2 rounded-lg">
                    {person.notes}
                  </p>
                )}

                <div className="mt-3 space-y-1.5">
                  {person.accounts.length === 0 ? (
                    <span className="text-xs text-slate-400 italic">No accounts linked yet.</span>
                  ) : (
                    person.accounts.map((link) => {
                      const meta = ACCOUNT_TYPE_META[link.account_type];
                      return (
                        <div
                          key={link.firefly_account_id}
                          className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${meta.chipClass}`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-[10px] uppercase tracking-wide shrink-0">
                              {meta.label}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-white/80 border border-current/20 text-[10px] font-bold shrink-0">
                              {link.currency_code}
                            </span>
                            <span className="truncate font-medium">
                              {link.account_name ?? `Account #${link.firefly_account_id}`}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {link.account_type === 'liability' &&
                              link.current_balance != null && (
                                <span className="text-[11px] font-mono opacity-80">
                                  {link.current_balance}
                                </span>
                              )}
                            {link.active === false && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                Inactive
                              </span>
                            )}
                            {link.account_name === null && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                                Unresolved
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {modalOpen && (
        <PersonFormModal
          person={editingPerson}
          expenseAccounts={expenseAccounts}
          liabilityAccounts={liabilityAccounts}
          revenueAccounts={revenueAccounts}
          refundMappedLiabilityIds={refundMappedLiabilityIds}
          onClose={() => setModalOpen(false)}
          onSaved={onChanged}
        />
      )}

      {smartSuggestOpen && (
        <SmartSuggestPeopleModal
          onClose={() => setSmartSuggestOpen(false)}
          onApplied={onChanged}
        />
      )}

      {deletingPerson && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-person-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-slate-200 space-y-4">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-red-50 text-red-600">
                <Users className="w-5 h-5" />
              </div>
              <h3 id="delete-person-title" className="text-base font-bold text-slate-900">
                Delete &quot;{deletingPerson.display_name}&quot;?
              </h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes only local companion links. Linked Expense accounts revert to
              Unclassified, and Firefly III accounts or transactions are never deleted.
            </p>
            {deleteError && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 p-2 rounded-lg">
                {deleteError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeletingPerson(null)}
                className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={handleConfirmDelete}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                {deleteBusy ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

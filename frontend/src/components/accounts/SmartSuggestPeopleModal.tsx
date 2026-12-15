import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import {
  PersonAccountLinkCreate,
  PersonAccountType,
  PersonSuggestedAccount,
  PersonSuggestion,
} from '../../types';

interface SmartSuggestPeopleModalProps {
  onClose: () => void;
  onApplied: () => Promise<void>;
}

interface SuggestionDraft {
  key: string;
  suggestion: PersonSuggestion;
  displayName: string;
  selectedIds: number[];
  status: 'pending' | 'saving' | 'applied' | 'error';
  error: string | null;
}

const ACCOUNT_TYPE_LABELS: Record<PersonAccountType, { label: string; badgeClass: string }> = {
  expense: {
    label: 'Expense',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  liability: {
    label: 'IOU',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  revenue: {
    label: 'Margins',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
};

function isHardOccupiedConflict(
  suggestion: PersonSuggestion,
  acc: PersonSuggestedAccount
): boolean {
  return (
    suggestion.mode === 'attach_existing' &&
    acc.slot_conflict &&
    (acc.conflict_kind
      ? acc.conflict_kind === 'existing_person_slot'
      : !suggestion.accounts.some(
          (other) =>
            other.firefly_account_id !== acc.firefly_account_id &&
            slotKey(other) === slotKey(acc) &&
            !other.slot_conflict
        ))
  );
}

function slotKey(acc: PersonSuggestedAccount): string {
  return `${acc.account_type}:${acc.currency_code.trim().toUpperCase()}`;
}

export const SmartSuggestPeopleModal: React.FC<SmartSuggestPeopleModalProps> = ({
  onClose,
  onApplied,
}) => {
  const [drafts, setDrafts] = useState<SuggestionDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [applyingAll, setApplyingAll] = useState(false);

  const loadSuggestions = async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const items = await api.people.suggestions(signal);
      if (signal?.aborted) return;
      setDrafts(
        items.map((suggestion, idx) => ({
          key: `${suggestion.mode}:${suggestion.existing_person_id ?? idx}:${suggestion.suggested_name}`,
          suggestion,
          displayName: suggestion.suggested_name,
          selectedIds: suggestion.accounts
            .filter((acc) => acc.selected_by_default)
            .map((acc) => acc.firefly_account_id),
          status: 'pending',
          error: null,
        }))
      );
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setLoadError(
        err instanceof Error ? err.message : 'Failed to load Smart Suggest groups from Firefly'
      );
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    loadSuggestions(controller.signal);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applyingAll) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [applyingAll, onClose]);

  const attachDrafts = useMemo(
    () => drafts.filter((d) => d.suggestion.mode === 'attach_existing'),
    [drafts]
  );
  const createDrafts = useMemo(
    () => drafts.filter((d) => d.suggestion.mode === 'create_new'),
    [drafts]
  );

  const actionableCount = useMemo(
    () => drafts.filter((d) => d.status !== 'applied' && d.selectedIds.length > 0).length,
    [drafts]
  );

  const updateDraft = (key: string, updater: (draft: SuggestionDraft) => SuggestionDraft) => {
    setDrafts((prev) => prev.map((d) => (d.key === key ? updater(d) : d)));
  };

  const toggleAccount = (draft: SuggestionDraft, acc: PersonSuggestedAccount) => {
    if (draft.status === 'applied' || draft.status === 'saving') return;
    if (isHardOccupiedConflict(draft.suggestion, acc)) return;

    const alreadySelected = draft.selectedIds.includes(acc.firefly_account_id);
    if (alreadySelected) {
      updateDraft(draft.key, (current) => ({
        ...current,
        selectedIds: current.selectedIds.filter((id) => id !== acc.firefly_account_id),
        status: current.status === 'error' ? 'pending' : current.status,
        error: null,
      }));
      return;
    }

    const selectedSlots = new Set(
      draft.suggestion.accounts
        .filter((item) => draft.selectedIds.includes(item.firefly_account_id))
        .map(slotKey)
    );
    if (selectedSlots.has(slotKey(acc))) return;

    updateDraft(draft.key, (current) => ({
      ...current,
      selectedIds: [...current.selectedIds, acc.firefly_account_id],
      status: current.status === 'error' ? 'pending' : current.status,
      error: null,
    }));
  };

  const applyDraft = async (
    draft: SuggestionDraft,
    { refresh = true }: { refresh?: boolean } = {}
  ): Promise<boolean> => {
    const selectedAccounts: PersonAccountLinkCreate[] = draft.suggestion.accounts
      .filter((acc) => draft.selectedIds.includes(acc.firefly_account_id))
      .map((acc) => ({
        firefly_account_id: acc.firefly_account_id,
        account_type: acc.account_type,
      }));

    if (selectedAccounts.length === 0) return true;

    if (draft.suggestion.mode === 'create_new' && !draft.displayName.trim()) {
      updateDraft(draft.key, (current) => ({
        ...current,
        status: 'error',
        error: 'Display name is required.',
      }));
      return false;
    }

    updateDraft(draft.key, (current) => ({ ...current, status: 'saving', error: null }));
    try {
      if (
        draft.suggestion.mode === 'attach_existing' &&
        draft.suggestion.existing_person_id != null
      ) {
        await api.people.bulkAddAccounts(
          draft.suggestion.existing_person_id,
          selectedAccounts
        );
      } else {
        await api.people.create({
          display_name: draft.displayName.trim(),
          accounts: selectedAccounts,
        });
      }
      updateDraft(draft.key, (current) => ({ ...current, status: 'applied', error: null }));
      if (refresh) {
        await onApplied();
      }
      return true;
    } catch (err: unknown) {
      updateDraft(draft.key, (current) => ({
        ...current,
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to apply suggestion',
      }));
      return false;
    }
  };

  const handleConfirmAll = async () => {
    const pending = drafts.filter(
      (d) => d.status !== 'applied' && d.selectedIds.length > 0
    );
    if (pending.length === 0) return;

    setApplyingAll(true);
    let allSucceeded = true;
    let anySucceeded = false;
    try {
      for (const draft of pending) {
        const ok = await applyDraft(draft, { refresh: false });
        if (ok) {
          anySucceeded = true;
        } else {
          allSucceeded = false;
        }
      }
      if (anySucceeded) {
        await onApplied();
      }
      if (allSucceeded) {
        onClose();
      }
    } finally {
      setApplyingAll(false);
    }
  };

  const renderCard = (draft: SuggestionDraft) => {
    const { suggestion } = draft;
    const isApplied = draft.status === 'applied';
    const isSaving = draft.status === 'saving';
    const selectedSet = new Set(draft.selectedIds);
    const selectedSlots = new Set(
      suggestion.accounts
        .filter((acc) => selectedSet.has(acc.firefly_account_id))
        .map(slotKey)
    );

    return (
      <article
        key={draft.key}
        className={`rounded-xl border p-4 space-y-3 transition ${
          isApplied
            ? 'border-emerald-200 bg-emerald-50/40'
            : 'border-slate-200 bg-white shadow-xs'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            {suggestion.mode === 'create_new' ? (
              <input
                type="text"
                aria-label={`Display name for ${suggestion.suggested_name}`}
                value={draft.displayName}
                disabled={isApplied || isSaving || applyingAll}
                onChange={(e) =>
                  updateDraft(draft.key, (current) => ({
                    ...current,
                    displayName: e.target.value,
                    status: current.status === 'error' ? 'pending' : current.status,
                    error: null,
                  }))
                }
                className="w-full max-w-sm px-2.5 py-1.5 border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 bg-white disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            ) : (
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="font-bold text-sm text-slate-900">
                  {suggestion.suggested_name}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isApplied ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Applied
              </span>
            ) : (
              <button
                type="button"
                disabled={isSaving || applyingAll || draft.selectedIds.length === 0}
                onClick={() => applyDraft(draft)}
                className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-semibold transition cursor-pointer"
              >
                {isSaving ? 'Applying...' : 'Confirm'}
              </button>
            )}
          </div>
        </div>

        {draft.error && (
          <div
            role="alert"
            className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-1.5"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{draft.error}</span>
          </div>
        )}

        <div className="space-y-1.5">
          {suggestion.accounts.map((acc) => {
            const checked = selectedSet.has(acc.firefly_account_id);
            const hardConflict = isHardOccupiedConflict(suggestion, acc);
            const siblingBlocked = !checked && selectedSlots.has(slotKey(acc));
            const disabled =
              isApplied || isSaving || applyingAll || hardConflict || siblingBlocked;
            const meta = ACCOUNT_TYPE_LABELS[acc.account_type];
            const showConflictBadge = hardConflict || siblingBlocked;
            const conflictBadgeText = hardConflict
              ? acc.conflict_reason ?? `Already has ${acc.currency_code} slot`
              : `${acc.currency_code} slot already selected`;

            return (
              <label
                key={acc.firefly_account_id}
                className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs transition ${
                  disabled
                    ? 'bg-slate-50 border-slate-200 text-slate-500 cursor-not-allowed'
                    : 'bg-white border-slate-200 hover:bg-slate-50 cursor-pointer'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleAccount(draft, acc)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase shrink-0 ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[10px] font-bold shrink-0">
                    {acc.currency_code}
                  </span>
                  <span className="font-medium text-slate-800 truncate">
                    {acc.account_name}
                  </span>
                </div>

                {showConflictBadge && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md shrink-0">
                    <AlertTriangle className="w-3 h-3" />
                    {conflictBadgeText}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </article>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-100"
      role="dialog"
      aria-modal="true"
      aria-labelledby="smart-suggest-title"
    >
      <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-xl border border-slate-200">
        <div className="flex items-start justify-between p-6 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-50 text-indigo-600">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 id="smart-suggest-title" className="text-lg font-bold text-slate-900">
                Smart Suggest from Firefly
              </h2>
              <p className="text-xs text-slate-500">
                Review unlinked IOU, Margins, and matching Expense accounts grouped by name.
                Nothing is saved until you confirm.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={applyingAll}
            onClick={onClose}
            aria-label="Close modal"
            className="text-slate-400 hover:text-slate-600 disabled:opacity-50 p-1 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {loading ? (
            <div role="status" className="py-12 text-center text-sm text-slate-500">
              Scanning Firefly III accounts...
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{loadError}</span>
              </div>
              <button
                type="button"
                onClick={() => loadSuggestions()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-red-200 font-semibold text-red-800 hover:bg-red-100 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              All matching IOU, Margins, and Person Expense accounts are already linked.
            </div>
          ) : (
            <>
              {attachDrafts.length > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-indigo-600" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Attach to Existing People
                    </h3>
                  </div>
                  <div className="space-y-3">{attachDrafts.map(renderCard)}</div>
                </section>
              )}

              {createDrafts.length > 0 && (
                <section className="space-y-3">
                  <div className="flex items-center gap-2">
                    <UserPlus className="w-4 h-4 text-emerald-600" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Create New People
                    </h3>
                  </div>
                  <div className="space-y-3">{createDrafts.map(renderCard)}</div>
                </section>
              )}
            </>
          )}
        </div>

        <div className="p-5 border-t border-slate-100 flex items-center justify-between gap-3 bg-slate-50/70 rounded-b-2xl">
          <button
            type="button"
            disabled={applyingAll}
            onClick={onClose}
            className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>

          {drafts.length > 0 && (
            <button
              type="button"
              disabled={applyingAll || actionableCount === 0}
              onClick={handleConfirmAll}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold shadow-xs transition cursor-pointer"
            >
              {applyingAll ? 'Applying...' : 'Confirm All Selected'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

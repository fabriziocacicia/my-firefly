import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Plus, Save, Search, Tag as TagIcon, Users, X } from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  FireflyBillBrief,
  Person,
  SharedSubscription,
} from '../../types';
import { CategoryCombobox } from '../common/CategoryCombobox';
import { StoreCombobox } from '../common/StoreCombobox';
import {
  formatCents,
  formatCentsInput,
  getErrorMessage,
  getPersonLiabilityForCurrency,
  parseEuroInputToCents,
} from './subscriptionUtils';

interface TagListEditorProps {
  id: string;
  label: string;
  tags: string[];
  availableTags: string[];
  onChange: (nextTags: string[]) => void;
  placeholder?: string;
}

const TagListEditor: React.FC<TagListEditorProps> = ({
  id,
  label,
  tags,
  availableTags,
  onChange,
  placeholder = 'Search or add Firefly tags...',
}) => {
  const listboxId = `${id}-listbox`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setActiveIndex(-1);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const addTagsList = (items: string[]) => {
    const cleaned = items.map((item) => item.trim()).filter(Boolean);
    if (cleaned.length === 0) return;

    const merged = [...tags];
    for (const tag of cleaned) {
      if (!merged.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
        merged.push(tag);
      }
    }
    onChange(merged);
    setDraft('');
    setActiveIndex(-1);
  };

  const addDraftTags = () => {
    addTagsList(draft.split(','));
  };

  const selectedLower = new Set(tags.map((t) => t.toLowerCase()));
  const trimmed = draft.trim();
  const queryLower = trimmed.toLowerCase();

  const matchingTags = availableTags
    .filter(
      (tag) =>
        !selectedLower.has(tag.toLowerCase()) &&
        (!queryLower || tag.toLowerCase().includes(queryLower))
    )
    .slice(0, 30);

  const exactSelectedOrSuggested =
    trimmed.length === 0 ||
    selectedLower.has(queryLower) ||
    matchingTags.some((t) => t.toLowerCase() === queryLower);

  const showCreateOption = trimmed.length > 0 && !exactSelectedOrSuggested && !trimmed.includes(',');

  type TagOption =
    | { type: 'existing'; name: string }
    | { type: 'create'; name: string };

  const options: TagOption[] = [
    ...matchingTags.map((name) => ({ type: 'existing' as const, name })),
    ...(showCreateOption ? [{ type: 'create' as const, name: trimmed }] : []),
  ];

  const handleSelectOption = (option: TagOption) => {
    addTagsList([option.name]);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(options.length > 0 ? 0 : -1);
      } else if (options.length > 0) {
        setActiveIndex((prev) => (prev < options.length - 1 ? prev + 1 : 0));
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setActiveIndex(options.length > 0 ? options.length - 1 : -1);
      } else if (options.length > 0) {
        setActiveIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1));
      }
      return;
    }
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.nativeEvent.preventDefault?.();
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Tab') {
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isOpen && activeIndex >= 0 && activeIndex < options.length) {
        handleSelectOption(options[activeIndex]);
      } else {
        addDraftTags();
        setIsOpen(false);
      }
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <label htmlFor={id} className="block text-xs font-semibold text-slate-700 mb-1">
        {label}
      </label>
      <div className="flex space-x-2">
        <div className="relative flex-1">
          <TagIcon className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            id={id}
            type="text"
            role="combobox"
            aria-expanded={isOpen}
            aria-controls={listboxId}
            aria-autocomplete="list"
            value={draft}
            onFocus={() => setIsOpen(true)}
            onChange={(e) => {
              setDraft(e.target.value);
              setIsOpen(true);
              setActiveIndex(-1);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="w-full pl-8 pr-3 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
          />

          {isOpen && options.length > 0 && (
            <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden max-h-48 overflow-y-auto">
              <ul
                id={listboxId}
                role="listbox"
                aria-label={`${label} suggestions`}
                className="divide-y divide-slate-100 text-xs py-1"
              >
                {options.map((opt, idx) => {
                  const isActive = activeIndex === idx;
                  return (
                    <li
                      key={`${opt.type}-${opt.name}`}
                      role="option"
                      aria-selected={isActive}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectOption(opt);
                      }}
                      className={`px-3 py-1.5 flex items-center gap-1.5 cursor-pointer transition-colors ${
                        opt.type === 'create'
                          ? 'bg-indigo-50/60 text-indigo-700 font-medium'
                          : isActive
                            ? 'bg-indigo-50 text-indigo-900'
                            : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.type === 'create' ? (
                        <>
                          <Plus className="w-3 h-3 shrink-0" />
                          <span>Add &quot;{opt.name}&quot;</span>
                        </>
                      ) : (
                        <span>{opt.name}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            addDraftTags();
            setIsOpen(false);
          }}
          disabled={!draft.trim()}
          className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center space-x-1 transition"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add</span>
        </button>
      </div>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-medium"
            >
              <span>{tag}</span>
              <button
                type="button"
                onClick={() => onChange(tags.filter((item) => item !== tag))}
                aria-label={`Remove tag ${tag}`}
                className="text-indigo-500 hover:text-indigo-800"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export interface SharedSubscriptionConfigModalProps {
  subscription: SharedSubscription;
  people: Person[];
  peopleLoadError?: string | null;
  bills: FireflyBillBrief[];
  assetAccounts: FireflyAssetAccount[];
  categories: string[];
  availableTags?: string[];
  onClose: () => void;
  onSaved: (updated: SharedSubscription) => void;
}

export const SharedSubscriptionConfigModal: React.FC<SharedSubscriptionConfigModalProps> = ({
  subscription,
  people,
  peopleLoadError = null,
  bills,
  assetAccounts,
  categories,
  availableTags = [],
  onClose,
  onSaved,
}) => {
  const titleId = useId();
  const formId = useId();
  const totalInputRef = useRef<HTMLInputElement>(null);
  const [totalAmountInput, setTotalAmountInput] = useState(
    subscription.total_amount_cents > 0 ? formatCentsInput(subscription.total_amount_cents) : ''
  );
  const [selfWeight, setSelfWeight] = useState(String(subscription.self_weight || 1));
  const [personalExpenseAccountId, setPersonalExpenseAccountId] = useState<number | null>(
    subscription.personal_expense_account_id ?? null
  );
  const [personalExpenseAccountName, setPersonalExpenseAccountName] = useState<string>(
    subscription.personal_expense_account_name ?? ''
  );
  const [billId, setBillId] = useState<number | null>(subscription.bill_id ?? null);
  const [creditAssetAccountId, setCreditAssetAccountId] = useState<number | null>(
    subscription.supports_mixed_credit ? subscription.credit_asset_account_id ?? null : null
  );
  const [personalCategory, setPersonalCategory] = useState<string | null>(
    subscription.personal_category_name ?? null
  );
  const [memberCategory, setMemberCategory] = useState<string | null>(
    subscription.member_category_name ?? null
  );
  const [personalTags, setPersonalTags] = useState<string[]>(subscription.personal_tags ?? []);
  const [memberTags, setMemberTags] = useState<string[]>(subscription.member_tags ?? []);
  const [memberWeights, setMemberWeights] = useState<Record<number, string>>(() => {
    const map: Record<number, string> = {};
    for (const member of subscription.members) {
      map[member.person_id] = String(member.weight);
    }
    return map;
  });
  const [defaultRoundingTargetPersonId, setDefaultRoundingTargetPersonId] = useState<number | null>(
    subscription.default_rounding_target_person_id ?? null
  );
  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    totalInputRef.current?.focus();
    return () => {
      previousFocus?.focus?.();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, saving]);

  const activeBills = bills.filter((b) => b.active !== false);
  const billOptions = [...activeBills];
  if (
    subscription.bill_id !== null &&
    !billOptions.some((b) => b.id === subscription.bill_id)
  ) {
    billOptions.unshift({
      id: subscription.bill_id,
      name: subscription.bill_name || `Bill #${subscription.bill_id}`,
      active: false,
    });
  }

  const eligibleAssetAccounts = assetAccounts.filter((a) => a.active !== false);
  if (
    subscription.credit_asset_account_id !== null &&
    !eligibleAssetAccounts.some((a) => a.id === subscription.credit_asset_account_id)
  ) {
    eligibleAssetAccounts.unshift({
      id: subscription.credit_asset_account_id,
      name:
        subscription.credit_asset_account_name ||
        `Asset #${subscription.credit_asset_account_id}`,
      current_balance: '0.00',
      active: false,
      asset_type: 'digital_credit',
      is_exact_multiple: false,
      balance_discrepancy: 0,
    });
  }

  const selectedPeople = people.filter((person) => memberWeights[person.id] !== undefined);
  const trimmedMemberQuery = memberSearchQuery.trim();
  const memberQueryLower = trimmedMemberQuery.toLowerCase();
  const filteredPeople = memberQueryLower
    ? people.filter((person) => {
        const liability = getPersonLiabilityForCurrency(
          person,
          subscription.currency_code
        );
        const iouLabel = liability
          ? liability.account_name || `#${liability.firefly_account_id}`
          : '';
        return (
          person.display_name.toLowerCase().includes(memberQueryLower) ||
          iouLabel.toLowerCase().includes(memberQueryLower)
        );
      })
    : people;

  const toggleMember = (person: Person, checked: boolean) => {
    setError(null);
    if (checked) {
      setMemberWeights((prev) => ({
        ...prev,
        [person.id]: prev[person.id] ?? '1',
      }));
    } else {
      setMemberWeights((prev) => {
        const next = { ...prev };
        delete next[person.id];
        return next;
      });
      if (defaultRoundingTargetPersonId === person.id) {
        setDefaultRoundingTargetPersonId(null);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (peopleLoadError) {
      setError(
        `Cannot save configuration while People list failed to load (${peopleLoadError}). Refresh and try again.`
      );
      return;
    }

    const totalCents = parseEuroInputToCents(totalAmountInput);
    if (totalCents === null || totalCents < 1) {
      setError('Enter a valid monthly total greater than €0.00.');
      return;
    }

    const parsedSelfWeight = Number(selfWeight);
    if (!Number.isInteger(parsedSelfWeight) || parsedSelfWeight < 1) {
      setError('Your shares (self weight) must be a whole number of at least 1.');
      return;
    }

    if (!personalExpenseAccountId) {
      setError('Select a personal Firefly expense account for your share.');
      return;
    }

    const orderedMembers: { person_id: number; weight: number }[] = [];
    for (const person of people) {
      const rawWeight = memberWeights[person.id];
      if (rawWeight === undefined) continue;
      const liability = getPersonLiabilityForCurrency(person, subscription.currency_code);
      if (!liability || liability.active === false) {
        setError(
          `${person.display_name} does not have an active ${subscription.currency_code} IOU liability linked.`
        );
        return;
      }
      const parsedWeight = Number(rawWeight);
      if (!Number.isInteger(parsedWeight) || parsedWeight < 1) {
        setError(`Weight for ${person.display_name} must be a whole number of at least 1.`);
        return;
      }
      orderedMembers.push({ person_id: person.id, weight: parsedWeight });
    }

    setSaving(true);
    try {
      const updated = await api.sharedSubscriptions.update(subscription.slug, {
        currency_code: subscription.currency_code,
        total_amount_cents: totalCents,
        self_weight: parsedSelfWeight,
        default_rounding_target_person_id: defaultRoundingTargetPersonId,
        personal_expense_account_id: personalExpenseAccountId,
        bill_id: billId,
        credit_asset_account_id: subscription.supports_mixed_credit
          ? creditAssetAccountId
          : null,
        personal_category_name: personalCategory?.trim() || null,
        member_category_name: memberCategory?.trim() || null,
        personal_tags: personalTags,
        member_tags: memberTags,
        members: orderedMembers,
      });
      onSaved(updated);
      onClose();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to save shared subscription configuration.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between">
          <div>
            <h3 id={titleId} className="text-base font-bold text-slate-900">
              Configure {subscription.display_name}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Title template: <code className="text-slate-700 font-mono">{subscription.title_template}</code>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close configuration modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          id={formId}
          noValidate
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto px-6 py-5 space-y-5"
        >
          {(peopleLoadError || error) && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-start space-x-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {error ??
                  `People list failed to load (${peopleLoadError}). Saving is disabled to protect existing co-subscriber links.`}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="sub-config-total-amount"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Total Monthly Amount ({subscription.currency_code})
              </label>
              <input
                ref={totalInputRef}
                id="sub-config-total-amount"
                type="text"
                inputMode="decimal"
                required
                value={totalAmountInput}
                onChange={(e) => setTotalAmountInput(e.target.value)}
                placeholder="20.99"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="sub-config-self-weight"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Your Shares (Self Weight)
              </label>
              <input
                id="sub-config-self-weight"
                type="number"
                min={1}
                step={1}
                required
                value={selfWeight}
                onChange={(e) => setSelfWeight(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="sub-config-expense-account"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Personal Expense Account (Destination for Your Share)
            </label>
            <StoreCombobox
              id="sub-config-expense-account"
              value={personalExpenseAccountId}
              accountNameHint={personalExpenseAccountName}
              onChange={(id, name) => {
                setPersonalExpenseAccountId(id);
                setPersonalExpenseAccountName(name);
              }}
              placeholder="Search expense account (e.g. Spotify / Apple)..."
              required
            />
          </div>

          <div
            className={`grid grid-cols-1 ${
              subscription.supports_mixed_credit ? 'sm:grid-cols-2' : ''
            } gap-4`}
          >
            <div>
              <label
                htmlFor="sub-config-bill"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Firefly Bill (Optional, attached to your share)
              </label>
              <select
                id="sub-config-bill"
                value={billId ?? ''}
                onChange={(e) =>
                  setBillId(e.target.value ? Number(e.target.value) : null)
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              >
                <option value="">No bill linked</option>
                {billOptions.map((bill) => (
                  <option key={bill.id} value={bill.id}>
                    {bill.name}
                    {bill.active === false ? ' (Inactive)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {subscription.supports_mixed_credit && (
              <div>
                <label
                  htmlFor="sub-config-credit-account"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Apple / Digital Credit Asset Account (Optional)
                </label>
                <select
                  id="sub-config-credit-account"
                  value={creditAssetAccountId ?? ''}
                  onChange={(e) =>
                    setCreditAssetAccountId(e.target.value ? Number(e.target.value) : null)
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                >
                  <option value="">No credit account</option>
                  {eligibleAssetAccounts.map((acc) => {
                    const parsedBal = Number(acc.current_balance);
                    const balanceSuffix = Number.isFinite(parsedBal)
                      ? ` (${formatCents(Math.round(parsedBal * 100))})`
                      : '';
                    return (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                        {balanceSuffix}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="sub-config-personal-category"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Personal Split Category (Optional)
              </label>
              <CategoryCombobox
                id="sub-config-personal-category"
                selectedCategory={personalCategory}
                onChange={setPersonalCategory}
                categories={categories}
                size="sm"
                placeholder="Select personal category..."
              />
            </div>

            <div>
              <label
                htmlFor="sub-config-member-category"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Member IOU Split Category (Optional)
              </label>
              <CategoryCombobox
                id="sub-config-member-category"
                selectedCategory={memberCategory}
                onChange={setMemberCategory}
                categories={categories}
                size="sm"
                placeholder="Select IOU category..."
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <TagListEditor
              id="sub-config-personal-tags"
              label="Personal Split Tags"
              tags={personalTags}
              availableTags={availableTags}
              onChange={setPersonalTags}
              placeholder="e.g. Subscription"
            />
            <TagListEditor
              id="sub-config-member-tags"
              label="Member IOU Split Tags"
              tags={memberTags}
              availableTags={availableTags}
              onChange={setMemberTags}
              placeholder="e.g. Splitwise"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-slate-700 inline-flex items-center space-x-1.5">
                <Users className="w-3.5 h-3.5 text-indigo-600" />
                <span>Shared Members (People with {subscription.currency_code} IOU)</span>
              </span>
              <span className="text-[11px] text-slate-500">
                {trimmedMemberQuery
                  ? `Showing ${filteredPeople.length} of ${people.length} • ${selectedPeople.length} selected`
                  : `${selectedPeople.length} selected`}
              </span>
            </div>

            {people.length === 0 ? (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                No people found yet. Create people and link their{' '}
                {subscription.currency_code} IOU liability accounts in{' '}
                <strong>Accounts &amp; Chains → People</strong>.
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                  <input
                    id="sub-config-member-filter"
                    type="text"
                    aria-label="Filter shared members by name or IOU account"
                    value={memberSearchQuery}
                    onChange={(e) => setMemberSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && memberSearchQuery) {
                        e.preventDefault();
                        e.nativeEvent.preventDefault?.();
                        setMemberSearchQuery('');
                      } else if (e.key === 'Enter') {
                        e.preventDefault();
                      }
                    }}
                    placeholder="Filter by person or IOU account..."
                    className="w-full pl-8 pr-8 py-1.5 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                  />
                  {memberSearchQuery && (
                    <button
                      type="button"
                      onClick={() => setMemberSearchQuery('')}
                      aria-label="Clear member filter"
                      className="absolute right-2 top-1.5 p-0.5 text-slate-400 hover:text-slate-600 rounded"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {filteredPeople.length === 0 ? (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center justify-between gap-2">
                    <span>No people match &quot;{trimmedMemberQuery}&quot;.</span>
                    <button
                      type="button"
                      onClick={() => setMemberSearchQuery('')}
                      className="text-indigo-600 hover:text-indigo-800 font-semibold shrink-0"
                    >
                      Clear filter
                    </button>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-56 overflow-y-auto">
                    {filteredPeople.map((person) => {
                      const liability = getPersonLiabilityForCurrency(
                        person,
                        subscription.currency_code
                      );
                      const hasValidLiability =
                        liability !== null && liability.active !== false;
                      const isSelected = memberWeights[person.id] !== undefined;
                      const checkboxDisabled = !hasValidLiability && !isSelected;

                      return (
                        <div
                          key={person.id}
                          className="px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70"
                        >
                          <label className="flex items-start space-x-2.5 flex-1 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={checkboxDisabled}
                              onChange={(e) => toggleMember(person, e.target.checked)}
                              aria-label={`Include ${person.display_name}`}
                              className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:opacity-50"
                            />
                            <span className="min-w-0 block">
                              <span className="block text-xs font-semibold text-slate-800 truncate">
                                {person.display_name}
                              </span>
                              {hasValidLiability ? (
                                <span className="block text-[11px] text-emerald-700 truncate">
                                  IOU:{' '}
                                  {liability.account_name ||
                                    `#${liability.firefly_account_id}`}
                                </span>
                              ) : (
                                <span className="block text-[11px] text-amber-700">
                                  {liability
                                    ? `Inactive ${subscription.currency_code} IOU — update in Accounts & Chains → People`
                                    : `No ${subscription.currency_code} IOU linked — configure in Accounts & Chains → People`}
                                </span>
                              )}
                            </span>
                          </label>

                          {isSelected && (
                            <div className="flex items-center space-x-1.5 shrink-0">
                              <label
                                htmlFor={`member-weight-${person.id}`}
                                className="text-[11px] text-slate-500"
                              >
                                Shares
                              </label>
                              <input
                                id={`member-weight-${person.id}`}
                                type="number"
                                min={1}
                                step={1}
                                value={memberWeights[person.id]}
                                onChange={(e) =>
                                  setMemberWeights((prev) => ({
                                    ...prev,
                                    [person.id]: e.target.value,
                                  }))
                                }
                                aria-label={`Shares for ${person.display_name}`}
                                className="w-16 px-2 py-1 border border-slate-300 rounded-md text-xs text-center font-semibold"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label
              htmlFor="sub-config-rounding-target"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Default -0.01 € Rounding Recipient
            </label>
            <select
              id="sub-config-rounding-target"
              value={defaultRoundingTargetPersonId ?? ''}
              onChange={(e) =>
                setDefaultRoundingTargetPersonId(
                  e.target.value ? Number(e.target.value) : null
                )
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
            >
              <option value="">You (Personal — default)</option>
              {selectedPeople.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.display_name}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              Receives the 1 cent discount when shares do not divide evenly (can still be shifted per month in the live preview).
            </p>
          </div>
        </form>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex items-center justify-end space-x-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            disabled={saving || Boolean(peopleLoadError)}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center space-x-1.5 shadow-sm transition"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

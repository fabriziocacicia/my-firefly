import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, Cloud, Coins, Music2, Save, Wallet, X } from 'lucide-react';
import { api } from '../../api/client';
import {
  FireflyAssetAccount,
  FireflyBillBrief,
  Person,
  SharedSubscription,
} from '../../types';
import { useModalBackdropClose } from '../../hooks/useModalBackdropClose';
import { CategoryCombobox } from '../common/CategoryCombobox';
import { PortalSelect, PortalSelectOption } from '../common/PortalSelect';
import { StoreCombobox } from '../common/StoreCombobox';
import { FireflyBillCombobox } from './FireflyBillCombobox';
import { FireflyTagCombobox } from './FireflyTagCombobox';
import { SharedMembersPicker } from './SharedMembersPicker';
import {
  formatAssetAccountOptions,
  formatCents,
  formatCentsInput,
  getErrorMessage,
  getPersonLiabilityForCurrency,
  parseEuroInputToCents,
} from './subscriptionUtils';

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

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  const dialogRef = useRef<HTMLDivElement>(null);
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
        return;
      }
      if (e.key === 'Tab' && !e.defaultPrevented && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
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
  const parsedTotalCents = parseEuroInputToCents(totalAmountInput);
  const parsedSelfWeightNum = Number(selfWeight);
  const safeSelfWeight =
    Number.isInteger(parsedSelfWeightNum) && parsedSelfWeightNum >= 1 ? parsedSelfWeightNum : 1;
  const totalMemberShares = selectedPeople.reduce((acc, p) => {
    const w = Number(memberWeights[p.id]);
    return acc + (Number.isInteger(w) && w >= 1 ? w : 1);
  }, 0);
  const totalShares = safeSelfWeight + totalMemberShares;
  const maxParticipants = subscription.max_participants ?? null;
  const maxSharedMembers =
    maxParticipants !== null && maxParticipants >= 1 ? maxParticipants - 1 : null;

  const toggleMember = (person: Person, checked: boolean) => {
    setError(null);
    if (checked) {
      if (
        maxSharedMembers !== null &&
        memberWeights[person.id] === undefined &&
        Object.keys(memberWeights).length >= maxSharedMembers
      ) {
        setError(
          `${subscription.display_name} allows at most ${maxParticipants} participants total (You + ${maxSharedMembers} shared members).`
        );
        return;
      }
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

    if (parsedTotalCents === null || parsedTotalCents < 1) {
      setError('Enter a valid monthly total greater than €0.00.');
      return;
    }

    if (!Number.isInteger(parsedSelfWeightNum) || parsedSelfWeightNum < 1) {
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

    if (maxParticipants !== null && 1 + orderedMembers.length > maxParticipants) {
      setError(
        `${subscription.display_name} allows at most ${maxParticipants} participants total (You + ${maxSharedMembers} shared members).`
      );
      return;
    }

    setSaving(true);
    try {
      const updated = await api.sharedSubscriptions.update(subscription.slug, {
        currency_code: subscription.currency_code,
        total_amount_cents: parsedTotalCents,
        self_weight: parsedSelfWeightNum,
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

  const isSpotify = subscription.slug === 'spotify';
  const ServiceIcon = isSpotify ? Music2 : Cloud;
  const iconBadgeClass = isSpotify
    ? 'bg-emerald-50 text-emerald-700'
    : 'bg-sky-50 text-sky-700';

  const creditAssetOptions: PortalSelectOption[] = formatAssetAccountOptions(
    eligibleAssetAccounts,
    { prioritizeDigitalCredit: true }
  );

  const roundingOptions: PortalSelectOption[] = [
    {
      value: '',
      label: 'You (Personal — default)',
      description: 'Subtracted from your personal split',
    },
    ...selectedPeople.map((person) => ({
      value: String(person.id),
      label: person.display_name,
      description: 'Subtracted from member IOU split',
    })),
  ];

  const backdropHandlers = useModalBackdropClose({
    onClose,
    disabled: saving,
  });

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      {...backdropHandlers}
    >
      <div
        ref={dialogRef}
        className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className={`p-2 rounded-xl ${iconBadgeClass}`}>
              <ServiceIcon className="w-5 h-5" />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-bold text-slate-900">
                Configure {subscription.display_name}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Title template:{' '}
                <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px]">
                  {subscription.title_template}
                </code>
              </p>
            </div>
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
          className="flex-1 overflow-y-auto px-6 py-5 space-y-6"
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

          {/* Section 1: Plan & Firefly Accounts */}
          <section aria-labelledby={`${formId}-sec-accounts`} className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h4
                id={`${formId}-sec-accounts`}
                className="text-xs font-bold uppercase tracking-wider text-slate-500"
              >
                1. Plan &amp; Firefly Accounts
              </h4>
              {parsedTotalCents !== null && parsedTotalCents > 0 && (
                <span className="text-[11px] font-medium text-slate-600">
                  ~{formatCents(Math.ceil(parsedTotalCents / Math.max(1, totalShares)))} / share
                </span>
              )}
            </div>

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
                <FireflyBillCombobox
                  id="sub-config-bill"
                  value={billId}
                  bills={billOptions}
                  onChange={setBillId}
                />
              </div>

              {subscription.supports_mixed_credit && (
                <div>
                  <label
                    htmlFor="sub-config-credit-account"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Apple / Digital Credit Asset Account (Optional)
                  </label>
                  <PortalSelect
                    id="sub-config-credit-account"
                    searchable
                    clearable
                    clearLabel="No credit account (Clear)"
                    clearAriaLabel="Clear credit asset account"
                    listboxLabel="Apple / Digital Credit asset accounts"
                    placeholder="Search credit asset account (optional)..."
                    emptyMessage="No asset accounts found in Firefly III."
                    icon={<Wallet className="w-4 h-4 text-slate-400" />}
                    value={creditAssetAccountId !== null ? String(creditAssetAccountId) : ''}
                    options={creditAssetOptions}
                    onChange={(val) =>
                      setCreditAssetAccountId(val ? Number(val) : null)
                    }
                  />
                </div>
              )}
            </div>
          </section>

          {/* Section 2: Shared Members & Rounding */}
          <section aria-labelledby={`${formId}-sec-members`} className="space-y-4">
            <div className="border-b border-slate-100 pb-2">
              <h4
                id={`${formId}-sec-members`}
                className="text-xs font-bold uppercase tracking-wider text-slate-500"
              >
                2. Shared Members &amp; Rounding
              </h4>
            </div>

            <SharedMembersPicker
              people={people}
              currencyCode={subscription.currency_code}
              personalExpenseAccountName={personalExpenseAccountName}
              maxParticipants={maxParticipants}
              memberWeights={memberWeights}
              totalAmountCents={parsedTotalCents}
              selfWeight={safeSelfWeight}
              defaultRoundingTargetPersonId={defaultRoundingTargetPersonId}
              onToggleMember={toggleMember}
              onChangeWeight={(personId, weightValue) =>
                setMemberWeights((prev) => ({ ...prev, [personId]: weightValue }))
              }
            />

            <div>
              <label
                htmlFor="sub-config-rounding-target"
                className="block text-xs font-semibold text-slate-700 mb-1"
              >
                Default -0.01 € Rounding Recipient
              </label>
              <PortalSelect
                id="sub-config-rounding-target"
                searchable={false}
                listboxLabel="Default rounding recipient options"
                icon={<Coins className="w-4 h-4 text-slate-400" />}
                value={
                  defaultRoundingTargetPersonId !== null
                    ? String(defaultRoundingTargetPersonId)
                    : ''
                }
                options={roundingOptions}
                onChange={(val) =>
                  setDefaultRoundingTargetPersonId(val ? Number(val) : null)
                }
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Receives the 1 cent discount when shares do not divide evenly (can still be shifted per month in the live preview).
              </p>
            </div>
          </section>

          {/* Section 3: Firefly Split Categorization & Tags */}
          <section aria-labelledby={`${formId}-sec-tagging`} className="space-y-4">
            <div className="border-b border-slate-100 pb-2">
              <h4
                id={`${formId}-sec-tagging`}
                className="text-xs font-bold uppercase tracking-wider text-slate-500"
              >
                3. Firefly Split Categorization &amp; Tags
              </h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-3">
                <div className="text-xs font-bold text-slate-800">
                  Your Share (Personal Split)
                </div>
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
                <FireflyTagCombobox
                  id="sub-config-personal-tags"
                  label="Personal Split Tags"
                  tags={personalTags}
                  availableTags={availableTags}
                  onChange={setPersonalTags}
                  placeholder="e.g. Subscription"
                />
              </div>

              <div className="p-4 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-3">
                <div className="text-xs font-bold text-slate-800">
                  Co-Subscribers (Member IOU Splits)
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
                <FireflyTagCombobox
                  id="sub-config-member-tags"
                  label="Member IOU Split Tags"
                  tags={memberTags}
                  availableTags={availableTags}
                  onChange={setMemberTags}
                  placeholder="e.g. Splitwise"
                />
              </div>
            </div>
          </section>
        </form>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
            <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-900 font-bold tabular-nums">
              {maxParticipants !== null
                ? `${1 + selectedPeople.length} / ${maxParticipants} people`
                : `${1 + selectedPeople.length} ${
                    1 + selectedPeople.length === 1 ? 'person' : 'people'
                  }`}{' '}
              (You + {selectedPeople.length})
            </span>
            <span className="font-medium text-slate-600">
              {parsedTotalCents !== null && parsedTotalCents > 0
                ? `${formatCents(parsedTotalCents)} • `
                : ''}
              {totalShares} {totalShares === 1 ? 'share' : 'shares'}
            </span>
          </div>
          <div className="flex items-center space-x-2">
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
    </div>
  );
};

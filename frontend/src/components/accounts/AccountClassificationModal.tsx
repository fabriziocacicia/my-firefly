import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, HelpCircle, Music, User, X } from 'lucide-react';
import { api } from '../../api/client';
import { Company, FireflyExpenseAccount, MusicStoreProvider, Person } from '../../types';
import { BusinessTypesTagInput } from '../common/BusinessTypesTagInput';
import { CategoryCombobox } from '../common/CategoryCombobox';
import { CompanyCombobox, CompanySelection } from '../common/CompanyCombobox';
import { PersonCombobox, PersonSelection } from '../common/PersonCombobox';
import {
  EffectiveAccountRole,
  inferMusicStoreProviderFromName,
  MUSIC_STORE_PROVIDER_OPTIONS,
  normalizeRole,
  ROLE_META,
  ROLE_ORDER,
} from './roleUtils';

export type AssignedMusicProvidersMap = Partial<
  Record<MusicStoreProvider, { accountId: number; accountName: string }>
>;

interface AccountClassificationModalProps {
  account: FireflyExpenseAccount;
  companies: Company[];
  categories: string[];
  allAvailableBusinessTypes: string[];
  people?: Person[];
  assignedMusicProviders?: AssignedMusicProvidersMap;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

const EMPTY_PEOPLE: Person[] = [];

function getInitialBusinessTypes(
  account: FireflyExpenseAccount,
  effectiveRole: EffectiveAccountRole,
  companies: Company[]
): string[] {
  const rawBusinessTypes = account.business_types || [];
  if (effectiveRole !== 'chain') return rawBusinessTypes;

  const comp = companies.find((c) => c.id === account.company_id);
  const inherited = comp?.business_types?.length
    ? comp.business_types
    : account.inherited_business_types || [];
  const inheritedLower = new Set(inherited.map((t) => t.trim().toLowerCase()));
  return rawBusinessTypes.filter((t) => !inheritedLower.has(t.trim().toLowerCase()));
}

export const AccountClassificationModal: React.FC<AccountClassificationModalProps> = ({
  account,
  companies,
  categories,
  allAvailableBusinessTypes,
  people = EMPTY_PEOPLE,
  assignedMusicProviders = {},
  onClose,
  onSaved,
}) => {
  const initialRole = normalizeRole(account.role, account.company_id);
  const supportsInitialCategory = ['local_business', 'ecommerce', 'service'].includes(
    initialRole
  );

  const [modalRole, setModalRole] = useState<EffectiveAccountRole>(initialRole);
  const [modalCompanySelection, setModalCompanySelection] =
    useState<CompanySelection | null>({
      companyId: account.company_id ?? null,
      companyName: account.company_name ?? '',
      isNew: false,
    });
  const [modalCategory, setModalCategory] = useState<string | null>(
    supportsInitialCategory ? account.category || null : null
  );
  const [modalBusinessTypes, setModalBusinessTypes] = useState<string[]>(() =>
    getInitialBusinessTypes(account, initialRole, companies)
  );
  const [modalMusicProvider, setModalMusicProvider] = useState<MusicStoreProvider | ''>(
    initialRole === 'music_store' && account.music_store_provider
      ? account.music_store_provider
      : ''
  );
  const [modalPersonSelection, setModalPersonSelection] = useState<PersonSelection>(() => ({
    personId: account.person_id ?? null,
    personName: account.person_name ?? '',
    isNew: false,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const otherAssignedProviders = useMemo(() => {
    const taken: AssignedMusicProvidersMap = {};
    for (const [provider, owner] of Object.entries(assignedMusicProviders)) {
      if (owner && owner.accountId !== account.id) {
        taken[provider as MusicStoreProvider] = owner;
      }
    }
    return taken;
  }, [assignedMusicProviders, account.id]);

  const availableMusicProviders = useMemo(
    () => MUSIC_STORE_PROVIDER_OPTIONS.filter((opt) => !otherAssignedProviders[opt.value]),
    [otherAssignedProviders]
  );

  const selectedChainCompany = useMemo(() => {
    if (modalRole !== 'chain' || !modalCompanySelection?.companyId) return null;
    return companies.find((c) => c.id === modalCompanySelection.companyId) || null;
  }, [modalRole, modalCompanySelection, companies]);

  const chainInheritedTypes = useMemo(() => {
    return selectedChainCompany?.business_types || [];
  }, [selectedChainCompany]);

  // Ensure branch-specific types never duplicate types inherited from the selected chain
  useEffect(() => {
    if (modalRole === 'chain' && chainInheritedTypes.length > 0) {
      const inheritedLower = new Set(
        chainInheritedTypes.map((t) => t.trim().toLowerCase())
      );
      setModalBusinessTypes((prev) =>
        prev.filter((t) => !inheritedLower.has(t.trim().toLowerCase()))
      );
    }
  }, [modalRole, chainInheritedTypes]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      let companyId: number | null = null;
      let category: string | null = null;
      let businessTypes: string[] = [];
      let musicStoreProvider: MusicStoreProvider | null = null;

      let personId: number | null | undefined;
      if (modalRole === 'chain') {
        if (
          !modalCompanySelection?.companyId &&
          !modalCompanySelection?.companyName?.trim()
        ) {
          setError('Please select or enter a parent retail chain name.');
          setSaving(false);
          return;
        }

        if (modalCompanySelection.isNew && modalCompanySelection.companyName.trim()) {
          const created = await api.companies.create({
            name: modalCompanySelection.companyName.trim(),
            business_types:
              modalBusinessTypes.length > 0 ? modalBusinessTypes : undefined,
          });
          companyId = created.id;
          // The new chain owns these business_types; branch inherits them without duplicating
          businessTypes = [];
        } else {
          companyId = modalCompanySelection.companyId ?? null;
          const inheritedLower = new Set(
            chainInheritedTypes.map((t) => t.trim().toLowerCase())
          );
          businessTypes = modalBusinessTypes.filter(
            (t) => !inheritedLower.has(t.trim().toLowerCase())
          );
        }

        if (!companyId) {
          setError('Please select a valid parent chain.');
          setSaving(false);
          return;
        }
      } else if (modalRole === 'local_business') {
        category = modalCategory?.trim() || null;
        businessTypes = modalBusinessTypes;
      } else if (modalRole === 'ecommerce' || modalRole === 'service') {
        category = modalCategory?.trim() || null;
        businessTypes = [];
      } else if (modalRole === 'music_store') {
        if (!modalMusicProvider) {
          setError('Please select a music store provider.');
          setSaving(false);
          return;
        }
        const conflictOwner = otherAssignedProviders[modalMusicProvider];
        if (conflictOwner) {
          setError(
            `This music store provider is already assigned to ${conflictOwner.accountName}.`
          );
          setSaving(false);
          return;
        }
        musicStoreProvider = modalMusicProvider;
      } else if (modalRole === 'person') {
        if (modalPersonSelection.isNew && modalPersonSelection.personName.trim()) {
          await api.people.create({
            display_name: modalPersonSelection.personName.trim(),
            accounts: [{ firefly_account_id: account.id, account_type: 'expense' }],
          });
          await onSaved();
          onClose();
          return;
        }
        personId = modalPersonSelection.personId ?? null;
      }

      await api.accounts.updateMetadata(account.id, {
        role: modalRole,
        company_id: companyId,
        category,
        business_types: businessTypes,
        music_store_provider: musicStoreProvider,
        ...(modalRole === 'person' ? { person_id: personId ?? null } : {}),
      });

      await onSaved();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save classification');
    } finally {
      setSaving(false);
    }
  };

  const ActiveRoleIcon = ROLE_META[modalRole].icon;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-100"
      role="dialog"
      aria-modal="true"
      aria-labelledby="classify-account-title"
    >
      <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-xl border border-slate-200">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-50 text-indigo-600">
              <ActiveRoleIcon className="w-5 h-5" />
            </div>
            <div>
              <h2
                id="classify-account-title"
                className="text-base font-bold text-slate-900 leading-tight"
              >
                Classify: {account.name}
              </h2>
              <span className="text-xs text-slate-400 font-mono">
                Firefly Account #{account.id}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="text-slate-400 hover:text-slate-600 p-1 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {/* Role Selection Grid */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-2">
              Account Role
            </label>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_ORDER.map((roleKey) => {
                const meta = ROLE_META[roleKey];
                const Icon = meta.icon;
                const isSelected = modalRole === roleKey;

                return (
                  <button
                    key={roleKey}
                    type="button"
                    onClick={() => {
                      setModalRole(roleKey);
                      if (roleKey === 'music_store' && !modalMusicProvider) {
                        const inferred = inferMusicStoreProviderFromName(account.name);
                        if (inferred && !otherAssignedProviders[inferred]) {
                          setModalMusicProvider(inferred);
                        }
                      }
                      if (
                        roleKey === 'person' &&
                        !modalPersonSelection.personId &&
                        !modalPersonSelection.personName
                      ) {
                        const targetCur = (account.currency_code || 'EUR').trim().toUpperCase();
                        const normalizedAccountName = account.name
                          .trim()
                          .toLowerCase()
                          .replace(/\s+/g, ' ');
                        const nameMatch = people.find(
                          (p) =>
                            p.display_name.trim().toLowerCase().replace(/\s+/g, ' ') ===
                            normalizedAccountName
                        );
                        if (nameMatch) {
                          const slotTaken = nameMatch.accounts.some(
                            (a) =>
                              a.account_type === 'expense' &&
                              (a.currency_code || 'EUR').trim().toUpperCase() === targetCur &&
                              a.firefly_account_id !== account.id
                          );
                          setModalPersonSelection(
                            slotTaken
                              ? { personId: null, personName: '', isNew: false }
                              : {
                                  personId: nameMatch.id,
                                  personName: nameMatch.display_name,
                                  isNew: false,
                                }
                          );
                        } else if (account.name.trim()) {
                          setModalPersonSelection({
                            personId: null,
                            personName: account.name.trim(),
                            isNew: true,
                          });
                        }
                      }
                    }}
                    className={`p-3 rounded-xl border text-left flex items-start gap-2.5 transition cursor-pointer ${
                      isSelected
                        ? meta.modalTileActiveClass
                        : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 mt-0.5 shrink-0 ${
                        isSelected ? meta.modalIconActiveClass : 'text-slate-400'
                      }`}
                    />
                    <div>
                      <span className="font-semibold text-xs block">{meta.label}</span>
                      <span className="text-[11px] text-slate-400 block leading-tight mt-0.5">
                        {meta.description}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Conditional Inputs Based on Selected Role */}
          {modalRole === 'chain' && (
            <div className="space-y-3 pt-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Parent Retail Chain *
                </label>
                <CompanyCombobox
                  companies={companies}
                  selectedCompanyId={modalCompanySelection?.companyId ?? null}
                  initialNewName={
                    modalCompanySelection?.isNew
                      ? modalCompanySelection.companyName
                      : ''
                  }
                  onChange={(sel) => setModalCompanySelection(sel)}
                  placeholder="Search or type new chain (e.g. Conad, Lidl, Eni)..."
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Branch Business Types
                </label>
                <BusinessTypesTagInput
                  value={modalBusinessTypes}
                  onChange={setModalBusinessTypes}
                  inheritedTypes={chainInheritedTypes}
                  allAvailableTypes={allAvailableBusinessTypes}
                  placeholder="Add branch-specific type (e.g. Bar/Cafe, Carwash)..."
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  Types with badge <strong>Chain:</strong> are inherited automatically
                  from the parent chain. You can add extra types specific to this branch.
                </p>
              </div>
            </div>
          )}

          {modalRole === 'local_business' && (
            <div className="space-y-3 pt-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Business Types *
                </label>
                <BusinessTypesTagInput
                  value={modalBusinessTypes}
                  onChange={setModalBusinessTypes}
                  allAvailableTypes={allAvailableBusinessTypes}
                  placeholder="Add business type (e.g. Bar/Cafe, Tobacconist, Pharmacy)..."
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  Physical business types that describe this venue (multiple types
                  supported, e.g. Bar + Tobacconist).
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Sector Category Tag (Optional)
                </label>
                <CategoryCombobox
                  categories={categories}
                  selectedCategory={modalCategory}
                  onChange={(cat) => setModalCategory(cat)}
                  placeholder="Optional merchandise sector (e.g. Healthcare, Food)..."
                />
              </div>
            </div>
          )}

          {(modalRole === 'ecommerce' || modalRole === 'service') && (
            <div className="pt-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Sector Category Tag
              </label>
              <CategoryCombobox
                categories={categories}
                selectedCategory={modalCategory}
                onChange={(cat) => setModalCategory(cat)}
                placeholder="Search or type sector (e.g. Supplements, Electronics, Streaming)..."
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                Category tag indicating what this{' '}
                {modalRole === 'ecommerce' ? 'online shop' : 'service'} provides.
              </p>
            </div>
          )}

          {modalRole === 'music_store' && (
            <div className="space-y-2.5 pt-2">
              <div>
                <label
                  htmlFor="music-store-provider"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Music Store Provider *
                </label>
                <select
                  id="music-store-provider"
                  value={modalMusicProvider}
                  disabled={availableMusicProviders.length === 0}
                  onChange={(e) => setModalMusicProvider(e.target.value as MusicStoreProvider | '')}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500"
                >
                  <option value="">Select store provider...</option>
                  {MUSIC_STORE_PROVIDER_OPTIONS.map((opt) => {
                    const takenBy = otherAssignedProviders[opt.value];
                    return (
                      <option key={opt.value} value={opt.value} disabled={Boolean(takenBy)}>
                        {takenBy
                          ? `${opt.label} (already assigned to ${takenBy.accountName})`
                          : opt.label}
                      </option>
                    );
                  })}
                </select>
              </div>
              {availableMusicProviders.length === 0 ? (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    All 4 supported music store providers are already assigned to other expense accounts.
                  </span>
                </div>
              ) : (
                <div className="p-3 bg-rose-50/70 border border-rose-200/80 rounded-xl text-xs text-rose-900 flex items-start gap-2">
                  <Music className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    {modalMusicProvider
                      ? MUSIC_STORE_PROVIDER_OPTIONS.find((o) => o.value === modalMusicProvider)
                          ?.importModeHint
                      : 'Each provider maps 1-to-1 to a single expense account and is excluded from the grocery Firefly Backlog.'}
                  </span>
                </div>
              )}
            </div>
          )}

          {modalRole === 'person' && (
            <div className="space-y-2.5 pt-2">
              <div>
                <label
                  htmlFor="person-combobox-input"
                  className="block text-xs font-semibold text-slate-700 mb-1"
                >
                  Linked Person (Optional)
                </label>
                <PersonCombobox
                  id="person-combobox-input"
                  people={people}
                  selectedPersonId={modalPersonSelection.personId}
                  initialNewName={
                    modalPersonSelection.isNew ? modalPersonSelection.personName : ''
                  }
                  currentAccountId={account.id}
                  currentCurrencyCode={account.currency_code}
                  onChange={setModalPersonSelection}
                  placeholder="Search or create person (or leave unlinked)..."
                />
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center gap-2">
                <User className="w-4 h-4 text-slate-500 shrink-0" />
                <span>
                  Marked as a person. Link to a Person profile to connect this expense account
                  with their IOU &amp; Margins accounts.
                </span>
              </div>
            </div>
          )}

          {modalRole === 'unclassified' && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-slate-400 shrink-0" />
              <span>
                Standard account with no assigned role. You can classify it at any time.
              </span>
            </div>
          )}

          <div className="pt-4 border-t border-slate-100 flex items-center justify-end space-x-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || (modalRole === 'music_store' && availableMusicProviders.length === 0)}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold shadow-xs transition cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Classification'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

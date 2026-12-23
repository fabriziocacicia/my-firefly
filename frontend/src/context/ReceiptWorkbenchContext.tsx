import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { del, get, set } from 'idb-keyval';
import { api } from '../api/client';
import { queryKeys } from '../lib/queryKeys';
import {
  applyDraftItemUpdate,
  normalizeDraftItem,
  round2,
} from '../components/workbench/productUtils';
import {
  buildDefaultGroupTitle,
  computeSplitPreview,
  SplitPreviewResult,
} from '../components/workbench/splitPreviewUtils';
import { DraftReceiptItem, EntryMode, FireflyAssetAccount, PaymentMode } from '../types';

const DRAFT_STORAGE_KEY = 'firefly_receipt_draft';
const FILE_STORAGE_KEY = 'draft_receipt_file';
type AttachmentStatus = 'loading' | 'ready' | 'saving' | 'read-error' | 'write-error';
type DraftIssue = 'conflict' | 'storage' | null;

export function confirmDraftReload() {
  return window.confirm('Another tab changed the saved receipt. Reload that version and discard changes in this tab?');
}

function readStoredDraft() {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(DRAFT_STORAGE_KEY);
  } catch (err) {
    console.error('Failed to read draft receipt:', err);
    return undefined;
  }
}

const todayIso = (): string => new Date().toISOString().split('T')[0];

const nowTimeIso = (): string => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const defaultEntryMode = (): EntryMode =>
  typeof window !== 'undefined' && window.innerWidth < 768 ? 'stream' : 'grid';

const createTempId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

interface PersistedDraft {
  attachmentRevision?: string;
  fireflyAccountId: number | null;
  storeName: string;
  storeId?: number | null;
  purchaseDate: string;
  purchaseTime: string;
  basketDiscount: number;
  customGroupTitle: string | null;
  notes: string;
  sourceAccountId: number | null;
  paymentMode: PaymentMode;
  voucherAccountId: number | null;
  voucherCount: number;
  voucherUnitValue: number;
  draftItems: DraftReceiptItem[];
  savedReceiptId: number | null;
  activeMode: EntryMode;
}

const loadInitialDraft = (raw: string | null | undefined): PersistedDraft => {
  const fallback: PersistedDraft = {
    fireflyAccountId: null,
    storeName: '',
    storeId: null,
    purchaseDate: todayIso(),
    purchaseTime: nowTimeIso(),
    basketDiscount: 0,
    customGroupTitle: null,
    notes: '',
    sourceAccountId: null,
    paymentMode: 'single',
    voucherAccountId: null,
    voucherCount: 0,
    voucherUnitValue: 5.16,
    draftItems: [],
    savedReceiptId: null,
    activeMode: defaultEntryMode(),
  };

  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDraft>;
    const resolvedAccountId = typeof parsed.fireflyAccountId === 'number' ? parsed.fireflyAccountId : null;
    return {
      attachmentRevision: typeof parsed.attachmentRevision === 'string' ? parsed.attachmentRevision : undefined,
      fireflyAccountId: resolvedAccountId,
      storeName: typeof parsed.storeName === 'string' ? parsed.storeName : '',
      storeId: resolvedAccountId,
      purchaseDate: parsed.purchaseDate || todayIso(),
      purchaseTime: parsed.purchaseTime || nowTimeIso(),
      basketDiscount: typeof parsed.basketDiscount === 'number' ? parsed.basketDiscount : 0,
      customGroupTitle: typeof parsed.customGroupTitle === 'string' ? parsed.customGroupTitle : null,
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      sourceAccountId: parsed.sourceAccountId ?? null,
      paymentMode: parsed.paymentMode === 'split_vouchers' ? 'split_vouchers' : 'single',
      voucherAccountId: parsed.voucherAccountId ?? null,
      voucherCount: typeof parsed.voucherCount === 'number' ? parsed.voucherCount : 0,
      voucherUnitValue: typeof parsed.voucherUnitValue === 'number' ? parsed.voucherUnitValue : 5.16,
      draftItems: Array.isArray(parsed.draftItems)
        ? parsed.draftItems.map(normalizeDraftItem)
        : [],
      savedReceiptId: typeof parsed.savedReceiptId === 'number' ? parsed.savedReceiptId : null,
      activeMode: parsed.activeMode === 'stream' || parsed.activeMode === 'grid'
        ? parsed.activeMode
        : defaultEntryMode(),
    };
  } catch (err) {
    console.error('Failed to parse draft receipt:', err);
    return fallback;
  }
};

export type DraftItemInput = Omit<DraftReceiptItem, 'temp_id' | 'line_total'>;

interface ReceiptWorkbenchContextValue {
  fireflyAccountId: number | null;
  setFireflyAccountId: (id: number | null) => void;
  storeName: string;
  setStoreName: (name: string) => void;
  purchaseDate: string;
  setPurchaseDate: (date: string) => void;
  purchaseTime: string;
  setPurchaseTime: (time: string) => void;
  basketDiscount: number;
  setBasketDiscount: (discount: number) => void;
  groupTitle: string;
  setGroupTitle: (title: string) => void;
  isGroupTitleCustom: boolean;
  resetGroupTitle: () => void;
  defaultGroupTitle: string;
  splitPreview: SplitPreviewResult;
  notes: string;
  setNotes: (notes: string) => void;
  sourceAccountId: number | null;
  setSourceAccountId: (id: number | null) => void;
  paymentMode: PaymentMode;
  setPaymentMode: (mode: PaymentMode) => void;
  voucherAccountId: number | null;
  setVoucherAccountId: (id: number | null) => void;
  voucherCount: number;
  setVoucherCount: (count: number) => void;
  voucherUnitValue: number;
  setVoucherUnitValue: (value: number) => void;
  draftItems: DraftReceiptItem[];
  savedReceiptId: number | null;
  setSavedReceiptId: (id: number | null) => void;
  activeMode: EntryMode;
  setActiveMode: (mode: EntryMode) => void;
  attachedFile: File | null;
  setAttachedFile: (file: File | null) => void;
  attachmentStatus: AttachmentStatus;
  draftIssue: DraftIssue;
  persistDraft: () => DraftIssue;
  submitting: boolean;
  setSubmitting: (busy: boolean) => void;

  addItem: (item: DraftItemInput) => void;
  updateItem: (tempId: string, updates: Partial<DraftItemInput>) => void;
  removeItem: (tempId: string) => void;
  clearDraft: () => void;

  computedItemsSum: number;
  calculatedSum: number;
  canSaveLocally: boolean;
  canPushToFirefly: boolean;

  assetAccounts: FireflyAssetAccount[];
  assetAccountsError: string | null;
  mealVoucherAccounts: FireflyAssetAccount[];
  selectedSourceAccount: FireflyAssetAccount | undefined;
  selectedVoucherAccount: FireflyAssetAccount | undefined;
  usableVouchers: number | null;
  maxByTotal: number;
  maxVouchers: number;
  voucherCovered: number;
  cardRemainder: number;
  requiresSourceAccount: boolean;
  voucherLimitExceeded: boolean;
}

const ReceiptWorkbenchContext = createContext<ReceiptWorkbenchContextValue | undefined>(undefined);

export const ReceiptWorkbenchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [raw] = useState(readStoredDraft);
  const [initial] = useState(() => loadInitialDraft(raw));
  const lastStored = useRef({ raw, draft: initial });
  const [draftIssue, setDraftIssue] = useState<DraftIssue>(raw === undefined ? 'storage' : null);

  const [fireflyAccountId, setFireflyAccountId] = useState<number | null>(initial.fireflyAccountId);
  const [storeName, setStoreName] = useState<string>(initial.storeName);
  const [purchaseDate, setPurchaseDate] = useState<string>(initial.purchaseDate);
  const [purchaseTime, setPurchaseTime] = useState<string>(initial.purchaseTime);
  const [basketDiscount, setBasketDiscount] = useState<number>(initial.basketDiscount);
  const [customGroupTitle, setCustomGroupTitle] = useState<string | null>(initial.customGroupTitle);
  const [notes, setNotes] = useState<string>(initial.notes);
  const [sourceAccountId, setSourceAccountId] = useState<number | null>(initial.sourceAccountId);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(initial.paymentMode);
  const [voucherAccountId, setVoucherAccountId] = useState<number | null>(initial.voucherAccountId);
  const [voucherCount, setVoucherCount] = useState<number>(initial.voucherCount);
  const [voucherUnitValue, setVoucherUnitValue] = useState<number>(initial.voucherUnitValue);
  const [draftItems, setDraftItems] = useState<DraftReceiptItem[]>(initial.draftItems);
  const [savedReceiptId, setSavedReceiptId] = useState<number | null>(initial.savedReceiptId);
  const [activeMode, setActiveMode] = useState<EntryMode>(initial.activeMode);
  const [attachedFile, setAttachedFileState] = useState<File | null>(null);
  const [attachmentStatus, setAttachmentStatus] = useState<AttachmentStatus>('loading');
  const [submitting, setSubmitting] = useState(false);
  const { data: assetAccounts = [], error: assetError } = useQuery({
    queryKey: queryKeys.assetAccounts.all,
    queryFn: api.firefly.getAssetAccounts,
  });
  const assetAccountsError = assetError?.message ?? null;

  // Hydrate binary attachment from IndexedDB before allowing writes/deletions
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const storedFile = await get<File | Blob>(FILE_STORAGE_KEY);
        if (!cancelled && storedFile) {
          const normalized =
            storedFile instanceof File
              ? storedFile
              : new File([storedFile], 'receipt-attachment', {
                  type: storedFile.type || 'application/octet-stream',
                });
          setAttachedFileState(normalized);
        }
        if (!cancelled) setAttachmentStatus('ready');
      } catch (err) {
        console.error('Failed to hydrate attachment from IndexedDB:', err);
        if (!cancelled) setAttachmentStatus('read-error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const defaultGroupTitle = useMemo(
    () => buildDefaultGroupTitle(storeName, purchaseDate),
    [storeName, purchaseDate]
  );
  const isGroupTitleCustom = customGroupTitle !== null;
  const groupTitle = isGroupTitleCustom ? customGroupTitle : defaultGroupTitle;

  const setGroupTitle = useCallback((value: string) => {
    setCustomGroupTitle(value);
  }, []);

  const resetGroupTitle = useCallback(() => {
    setCustomGroupTitle(null);
  }, []);

  // A background tab may still have the pre-upload draft with no receipt ID.
  const checkDraft = useCallback((): DraftIssue => {
    const stored = readStoredDraft();
    if (stored !== undefined && stored === lastStored.current.raw) return null;
    const issue = stored === undefined ? 'storage' : 'conflict';
    setDraftIssue(issue);
    return issue;
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === DRAFT_STORAGE_KEY || event.key === null) checkDraft();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [checkDraft]);

  const writeSnapshot = useCallback((draft: PersistedDraft): DraftIssue => {
    const issue = checkDraft();
    if (issue) return issue;
    try {
      const serialized = JSON.stringify(draft);
      window.localStorage.setItem(DRAFT_STORAGE_KEY, serialized);
      lastStored.current = { raw: serialized, draft };
      setDraftIssue(null);
      return null;
    } catch (err) {
      console.error('Failed to persist draft receipt:', err);
      setDraftIssue('storage');
      return 'storage';
    }
  }, [checkDraft]);

  const persistDraft = useCallback(() => {
    return writeSnapshot({
      attachmentRevision: lastStored.current.draft.attachmentRevision,
      fireflyAccountId,
      storeName,
      storeId: fireflyAccountId,
      purchaseDate,
      purchaseTime,
      basketDiscount,
      customGroupTitle,
      notes,
      sourceAccountId,
      paymentMode,
      voucherAccountId,
      voucherCount,
      voucherUnitValue,
      draftItems,
      savedReceiptId,
      activeMode,
    });
  }, [
    writeSnapshot,
    fireflyAccountId,
    storeName,
    purchaseDate,
    purchaseTime,
    basketDiscount,
    customGroupTitle,
    notes,
    sourceAccountId,
    paymentMode,
    voucherAccountId,
    voucherCount,
    voucherUnitValue,
    draftItems,
    savedReceiptId,
    activeMode,
  ]);

  const initialPersist = useRef(persistDraft);
  useEffect(() => {
    if (persistDraft === initialPersist.current) return;
    // A retry must reuse the assigned ID even if the upload fails immediately.
    if (savedReceiptId !== null) {
      persistDraft();
      return;
    }
    const timer = window.setTimeout(persistDraft, 300);
    return () => window.clearTimeout(timer);
  }, [persistDraft, savedReceiptId]);

  const storeAttachment = useCallback((file: File | null) => {
    setAttachedFileState(file);
    setAttachmentStatus('saving');
    const write = file ? set(FILE_STORAGE_KEY, file) : del(FILE_STORAGE_KEY);
    write.then(
      () => setAttachmentStatus('ready'),
      err => {
        console.error('Failed to persist draft attachment to IndexedDB:', err);
        setAttachmentStatus('write-error');
      }
    );
  }, []);

  const setAttachedFile = useCallback((file: File | null) => {
    // IndexedDB changes alone do not generate storage events in the other tabs.
    if (writeSnapshot({ ...lastStored.current.draft, attachmentRevision: createTempId() })) return;
    storeAttachment(file);
  }, [storeAttachment, writeSnapshot]);

  const addItem = useCallback((item: DraftItemInput) => {
    const lineTotal =
      item.total_price !== undefined
        ? round2(item.total_price)
        : round2(item.quantity * item.paid_price);
    const newItem = normalizeDraftItem({
      ...item,
      temp_id: createTempId(),
      line_total: lineTotal,
    });
    setDraftItems(prev => [...prev, newItem]);
  }, []);

  const updateItem = useCallback((tempId: string, updates: Partial<DraftItemInput>) => {
    setDraftItems(prev =>
      prev.map(existing =>
        existing.temp_id === tempId ? applyDraftItemUpdate(existing, updates) : existing
      )
    );
  }, []);

  const removeItem = useCallback((tempId: string) => {
    setDraftItems(prev => prev.filter(item => item.temp_id !== tempId));
  }, []);

  const clearDraft = useCallback(() => {
    if (checkDraft()) return;
    setFireflyAccountId(null);
    setStoreName('');
    setPurchaseDate(todayIso());
    setPurchaseTime(nowTimeIso());
    setBasketDiscount(0);
    setCustomGroupTitle(null);
    setNotes('');
    setSourceAccountId(null);
    setPaymentMode('single');
    setVoucherAccountId(null);
    setVoucherCount(0);
    setVoucherUnitValue(5.16);
    setDraftItems([]);
    setSavedReceiptId(null);
    if (attachedFile) storeAttachment(null);
    try {
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
      lastStored.current = { raw: null, draft: loadInitialDraft(null) };
      setDraftIssue(null);
    } catch (err) {
      console.error('Failed to remove draft receipt:', err);
      setDraftIssue('storage');
    }
  }, [attachedFile, storeAttachment, checkDraft]);

  const computedItemsSum = useMemo(
    () => round2(draftItems.reduce((sum, item) => sum + item.line_total, 0)),
    [draftItems]
  );

  const calculatedSum = useMemo(
    () => round2(computedItemsSum - basketDiscount),
    [computedItemsSum, basketDiscount]
  );

  const mealVoucherAccounts = useMemo(
    () => assetAccounts.filter(a => a.asset_type === 'meal_voucher'),
    [assetAccounts]
  );

  const selectedSourceAccount = useMemo(
    () => assetAccounts.find(a => a.id === sourceAccountId),
    [assetAccounts, sourceAccountId]
  );

  const selectedVoucherAccount = useMemo(
    () => assetAccounts.find(a => a.id === voucherAccountId),
    [assetAccounts, voucherAccountId]
  );

  const isSelectedVoucherFlagged =
    selectedVoucherAccount?.asset_type === 'meal_voucher' &&
    Boolean(
      selectedVoucherAccount.voucher_unit_value &&
        selectedVoucherAccount.voucher_unit_value > 0
    );

  const totalCents = Math.round(Math.max(calculatedSum, 0) * 100);
  const activeUnitValue =
    isSelectedVoucherFlagged && selectedVoucherAccount?.voucher_unit_value
      ? selectedVoucherAccount.voucher_unit_value
      : voucherUnitValue;
  const unitCents = Math.round(Math.max(activeUnitValue, 0) * 100);

  const maxByTotal = unitCents > 0 ? Math.floor(totalCents / unitCents) : 0;
  const usableVouchers = isSelectedVoucherFlagged
    ? selectedVoucherAccount?.usable_vouchers ?? 0
    : null;
  const maxVouchers =
    usableVouchers !== null ? Math.min(usableVouchers, maxByTotal) : maxByTotal;

  const voucherCents =
    paymentMode === 'split_vouchers' ? Math.max(0, voucherCount) * unitCents : 0;
  const voucherCovered = Math.round(voucherCents) / 100;
  const cardRemainderCents =
    paymentMode === 'split_vouchers'
      ? Math.max(0, totalCents - voucherCents)
      : totalCents;
  const cardRemainder = Math.round(cardRemainderCents) / 100;

  const requiresSourceAccount =
    paymentMode !== 'split_vouchers' || cardRemainderCents > 0;
  const voucherLimitExceeded =
    paymentMode === 'split_vouchers' && voucherCount > maxVouchers;

  const splitPreview = useMemo(
    () =>
      computeSplitPreview({
        items: draftItems,
        calculatedSum,
        paymentMode,
        voucherCount,
        voucherUnitValue: activeUnitValue,
      }),
    [draftItems, calculatedSum, paymentMode, voucherCount, activeUnitValue]
  );

  const canSaveLocally =
    draftIssue !== 'conflict' &&
    (attachmentStatus === 'ready' || attachmentStatus === 'write-error') &&
    Boolean(fireflyAccountId) &&
    Boolean(purchaseTime.trim()) &&
    draftItems.length > 0 &&
    calculatedSum > 0 &&
    (paymentMode !== 'split_vouchers' || voucherCount <= maxByTotal) &&
    draftItems.every(
      i => i.product_id > 0 && i.quantity > 0 && i.package_size > 0 && i.paid_price >= 0
    );

  const canPushToFirefly =
    canSaveLocally &&
    (!requiresSourceAccount || Boolean(sourceAccountId)) &&
    (paymentMode !== 'split_vouchers' ||
      (Boolean(voucherAccountId) && voucherCount > 0 && !voucherLimitExceeded));

  const value = useMemo<ReceiptWorkbenchContextValue>(
    () => ({
      fireflyAccountId,
      setFireflyAccountId,
      storeName,
      setStoreName,
      purchaseDate,
      setPurchaseDate,
      purchaseTime,
      setPurchaseTime,
      basketDiscount,
      setBasketDiscount,
      groupTitle,
      setGroupTitle,
      isGroupTitleCustom,
      resetGroupTitle,
      defaultGroupTitle,
      splitPreview,
      notes,
      setNotes,
      sourceAccountId,
      setSourceAccountId,
      paymentMode,
      setPaymentMode,
      voucherAccountId,
      setVoucherAccountId,
      voucherCount,
      setVoucherCount,
      voucherUnitValue,
      setVoucherUnitValue,
      draftItems,
      savedReceiptId,
      setSavedReceiptId,
      activeMode,
      setActiveMode,
      attachedFile,
      setAttachedFile,
      attachmentStatus,
      draftIssue,
      persistDraft,
      submitting,
      setSubmitting,
      addItem,
      updateItem,
      removeItem,
      clearDraft,
      computedItemsSum,
      calculatedSum,
      canSaveLocally,
      canPushToFirefly,
      assetAccounts,
      assetAccountsError,
      mealVoucherAccounts,
      selectedSourceAccount,
      selectedVoucherAccount,
      usableVouchers,
      maxByTotal,
      maxVouchers,
      voucherCovered,
      cardRemainder,
      requiresSourceAccount,
      voucherLimitExceeded,
    }),
    [
      fireflyAccountId,
      storeName,
      purchaseDate,
      purchaseTime,
      basketDiscount,
      groupTitle,
      setGroupTitle,
      isGroupTitleCustom,
      resetGroupTitle,
      defaultGroupTitle,
      splitPreview,
      notes,
      sourceAccountId,
      paymentMode,
      voucherAccountId,
      voucherCount,
      voucherUnitValue,
      draftItems,
      savedReceiptId,
      activeMode,
      attachedFile,
      attachmentStatus,
      draftIssue,
      persistDraft,
      submitting,
      addItem,
      updateItem,
      removeItem,
      clearDraft,
      computedItemsSum,
      calculatedSum,
      canSaveLocally,
      canPushToFirefly,
      assetAccounts,
      assetAccountsError,
      mealVoucherAccounts,
      selectedSourceAccount,
      selectedVoucherAccount,
      usableVouchers,
      maxByTotal,
      maxVouchers,
      voucherCovered,
      cardRemainder,
      requiresSourceAccount,
      voucherLimitExceeded,
    ]
  );

  return (
    <ReceiptWorkbenchContext.Provider value={value}>
      {children}
    </ReceiptWorkbenchContext.Provider>
  );
};

export function useReceiptWorkbench(): ReceiptWorkbenchContextValue {
  const ctx = useContext(ReceiptWorkbenchContext);
  if (!ctx) {
    throw new Error('useReceiptWorkbench must be used inside a ReceiptWorkbenchProvider');
  }
  return ctx;
}

import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import * as storage from 'idb-keyval';
import { ReceiptWorkbenchProvider, useReceiptWorkbench } from '../../context/ReceiptWorkbenchContext';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
import type { FireflyAssetAccount } from '../../types';
import { WorkbenchHeader } from './WorkbenchHeader';

const DRAFT_KEY = 'firefly_receipt_draft';
const DEFAULT_COPY = "Draft autosave uses this browser's local storage.";
const SAVED_COPY = "Draft autosaved in this browser's local storage.";

function renderWorkbenchHeader() {
  const client = createTestQueryClient();
  client.setQueryData(queryKeys.assetAccounts.all, []);
  return render(
    <AppQueryProvider client={client} disablePersistence>
      <ReceiptWorkbenchProvider>
        <WorkbenchHeader />
      </ReceiptWorkbenchProvider>
    </AppQueryProvider>
  );
}

const waitForDebounce = () =>
  act(() => new Promise<void>(resolve => setTimeout(resolve, 350)));

afterEach(() => {
  mock.restore();
  window.localStorage.removeItem(DRAFT_KEY);
  window.localStorage.removeItem('firefly_receipt_attachment_version');
});

describe('WorkbenchHeader local draft autosave status', () => {
  it('preserves decimal drafts and only autosaves valid discount and voucher amounts', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ paymentMode: 'split_vouchers' }));
    renderWorkbenchHeader();
    const discount = await screen.findByPlaceholderText<HTMLInputElement>('0.00');
    const voucher = screen.getByDisplayValue<HTMLInputElement>('5.16');
    for (const field of [discount, voucher]) {
      expect(field.type).toBe('text');
      expect(field.inputMode).toBe('decimal');
      expect(field.autocomplete).toBe('off');
      fireEvent.change(field, { target: { value: '15,' } });
      expect(field.value).toBe('15,');
      expect(field.hasAttribute('aria-invalid')).toBe(false);
      fireEvent.change(field, { target: { value: '15,50' } });
      expect(field.value).toBe('15,50');
      fireEvent.change(field, { target: { value: '15,,5' } });
      expect(field.getAttribute('aria-invalid')).toBe('true');
    }
    expect(screen.getByLabelText('Computed receipt total').textContent).toBe('-€15.50');
    await waitForDebounce();
    expect(JSON.parse(window.localStorage.getItem(DRAFT_KEY)!)).toMatchObject({
      basketDiscount: 15.5, voucherUnitValue: 15.5,
    });
    fireEvent.change(discount, { target: { value: '' } });
    expect(screen.getByLabelText('Computed receipt total').textContent).toBe('€0.00');
  });

  it('shows an actionable alert on quota error, keeps edits in memory, and recovers only after a successful write', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    spyOn(console, 'error').mockImplementation(() => {});
    renderWorkbenchHeader();

    const notes = await screen.findByPlaceholderText<HTMLInputElement>('Optional slip note...');
    const originalSetItem = window.localStorage.setItem;
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      },
    });

    try {
      fireEvent.change(notes, { target: { value: 'Quota edit' } });
      await waitForDebounce();

      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('Could not autosave draft to browser storage');
      expect(screen.queryByText(SAVED_COPY)).toBeNull();
      expect(screen.queryByText(DEFAULT_COPY)).toBeNull();
      expect(notes.value).toBe('Quota edit');
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', {
        configurable: true,
        value: originalSetItem,
      });
    }

    fireEvent.change(notes, { target: { value: 'Recovered edit' } });
    // Before the debounce fires, a new edit must not announce success.
    expect(screen.getByRole('alert').textContent).toContain('Could not autosave draft');
    expect(screen.queryByText(SAVED_COPY)).toBeNull();

    await waitForDebounce();

    expect(window.localStorage.getItem(DRAFT_KEY)).toContain('Recovered edit');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(SAVED_COPY)).toBeTruthy();
  });

  it('reports autosaved status only after a normal debounced write succeeds', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    renderWorkbenchHeader();

    const notes = await screen.findByPlaceholderText<HTMLInputElement>('Optional slip note...');
    expect(screen.getByText(DEFAULT_COPY)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(notes, { target: { value: 'Normal edit' } });
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(screen.queryByText(SAVED_COPY)).toBeNull();

    await waitForDebounce();

    expect(window.localStorage.getItem(DRAFT_KEY)).toContain('Normal edit');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(SAVED_COPY)).toBeTruthy();
  });

  it('retries a failed autosave from the inline button without editing again', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    spyOn(console, 'error').mockImplementation(() => {});
    renderWorkbenchHeader();

    const notes = await screen.findByPlaceholderText<HTMLInputElement>('Optional slip note...');
    const originalSetItem = window.localStorage.setItem;
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      },
    });

    try {
      fireEvent.change(notes, { target: { value: 'Retry me' } });
      await waitForDebounce();

      expect(screen.getByRole('alert').textContent).toContain('Could not autosave draft');
      expect(screen.getByRole('button', { name: 'Retry autosave' })).toBeTruthy();
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', {
        configurable: true,
        value: originalSetItem,
      });
    }

    fireEvent.click(screen.getByRole('button', { name: 'Retry autosave' }));

    expect(window.localStorage.getItem(DRAFT_KEY)).toContain('Retry me');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(SAVED_COPY)).toBeTruthy();
  });

  it('preserves savedReceiptId and attachment when a write fails and succeeds on retry', async () => {
    const file = new File(['pdf'], 'receipt.pdf', { type: 'application/pdf' });
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ savedReceiptId: 12, notes: 'Before' })
    );
    spyOn(storage, 'get').mockResolvedValue(file);
    spyOn(console, 'error').mockImplementation(() => {});
    renderWorkbenchHeader();

    await screen.findByText('receipt.pdf');
    expect(screen.getByText('Saved Draft #12')).toBeTruthy();
    const notes = screen.getByPlaceholderText<HTMLInputElement>('Optional slip note...');

    const originalSetItem = window.localStorage.setItem;
    Object.defineProperty(window.localStorage, 'setItem', {
      configurable: true,
      value: () => {
        throw new DOMException('Storage full', 'QuotaExceededError');
      },
    });

    try {
      // With savedReceiptId set, persistDraft runs immediately without waiting for the debounce.
      fireEvent.change(notes, { target: { value: 'After' } });

      expect(screen.getByRole('alert').textContent).toContain('Could not autosave draft');
      expect(screen.getByText('Saved Draft #12')).toBeTruthy();
      expect(screen.getByText('receipt.pdf')).toBeTruthy();
      expect(notes.value).toBe('After');
    } finally {
      Object.defineProperty(window.localStorage, 'setItem', {
        configurable: true,
        value: originalSetItem,
      });
    }

    fireEvent.click(screen.getByRole('button', { name: 'Retry autosave' }));

    const saved = JSON.parse(window.localStorage.getItem(DRAFT_KEY)!);
    expect(saved.savedReceiptId).toBe(12);
    expect(saved.notes).toBe('After');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(SAVED_COPY)).toBeTruthy();
  });
});

describe('WorkbenchHeader cross-tab conflict alert and reload dialog', () => {
  it('warns on conflict, disables destructive controls, preserves edits on Cancel/Escape, and reloads on confirmation', async () => {
    let storedFile: File | undefined = new File(['v1'], 'receipt.pdf', {
      type: 'application/pdf',
    });
    spyOn(storage, 'get').mockImplementation(async () => storedFile);
    spyOn(storage, 'set').mockResolvedValue(undefined);
    spyOn(storage, 'del').mockResolvedValue(undefined);
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ notes: 'Initial note' }));

    renderWorkbenchHeader();
    await screen.findByText('receipt.pdf');
    const notes = screen.getByPlaceholderText<HTMLInputElement>('Optional slip note...');
    fireEvent.change(notes, { target: { value: 'Unsaved local note' } });

    // Another tab updates the draft and replaces the attachment with identical name and MIME type.
    storedFile = new File(['v2-replacement'], 'receipt.pdf', { type: 'application/pdf' });
    const newerDraft = JSON.stringify({ notes: 'Other tab note', savedReceiptId: 77 });
    window.localStorage.setItem(DRAFT_KEY, newerDraft);
    window.localStorage.setItem('firefly_receipt_attachment_version', 'other-tab-v2');
    const setItemSpy = spyOn(window.localStorage, 'setItem');
    setItemSpy.mockClear();

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'firefly_receipt_attachment_version',
          newValue: 'other-tab-v2',
          storageArea: window.localStorage,
        })
      );
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Another tab changed the saved receipt draft or attachment');
    expect(screen.getByTitle<HTMLButtonElement>('Clear current draft').disabled).toBe(true);
    expect(screen.getByTitle<HTMLButtonElement>('Remove attachment').disabled).toBe(true);

    // Open confirmation dialog and cancel: unsaved copy stays visible and storage is untouched.
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved copy' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Discard edits and reload saved copy?');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(notes.value).toBe('Unsaved local note');
    expect(screen.getByRole('alert').textContent).toContain('Another tab changed');
    expect(window.localStorage.getItem(DRAFT_KEY)).toBe(newerDraft);

    // Reopen and press Escape: also cancels and preserves local edits.
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved copy' }));
    const escapedDialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(escapedDialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(notes.value).toBe('Unsaved local note');

    // Confirm reload: applies newer fields, receipt ID badge, and re-enables Clear without autosaving.
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved copy' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Reload' }));

    expect(await screen.findByText('Saved Draft #77')).toBeTruthy();
    expect(notes.value).toBe('Other tab note');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTitle<HTMLButtonElement>('Clear current draft').disabled).toBe(false);

    await waitForDebounce();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('blocks Escape while reloading and shows an inline error if IndexedDB reload fails', async () => {
    const getSpy = spyOn(storage, 'get').mockResolvedValueOnce(
      new File(['v1'], 'receipt.pdf', { type: 'application/pdf' })
    );
    spyOn(console, 'error').mockImplementation(() => {});
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ notes: 'Local note' }));

    renderWorkbenchHeader();
    await screen.findByText('receipt.pdf');
    const notes = screen.getByPlaceholderText<HTMLInputElement>('Optional slip note...');
    fireEvent.change(notes, { target: { value: 'Unsaved edit' } });

    const deferred = Promise.withResolvers<File | undefined>();
    getSpy.mockReturnValueOnce(deferred.promise);
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ notes: 'Remote note' }));
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: DRAFT_KEY,
          newValue: JSON.stringify({ notes: 'Remote note' }),
          storageArea: window.localStorage,
        })
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Reload saved copy' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Reload' }));

    const busyButton = await screen.findByRole<HTMLButtonElement>('button', { name: 'Reloading...' });
    expect(busyButton.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();

    await act(async () => {
      deferred.reject(new Error('IDB locked'));
    });

    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Could not reload the saved draft');
    expect(notes.value).toBe('Unsaved edit');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(notes.value).toBe('Unsaved edit');
    expect(screen.getByText('receipt.pdf')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Another tab changed');
  });

  it('reloads a draft cleared in another tab and clears fields without writing back to localStorage', async () => {
    let storedFile: File | undefined = new File(['v1'], 'receipt.pdf', {
      type: 'application/pdf',
    });
    spyOn(storage, 'get').mockImplementation(async () => storedFile);
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ notes: 'Before remote clear' }));

    renderWorkbenchHeader();
    await screen.findByText('receipt.pdf');
    const notes = screen.getByPlaceholderText<HTMLInputElement>('Optional slip note...');

    const setItemSpy = spyOn(window.localStorage, 'setItem');
    storedFile = undefined;
    window.localStorage.removeItem(DRAFT_KEY);
    window.localStorage.setItem('firefly_receipt_attachment_version', 'remote-clear-token');
    setItemSpy.mockClear();

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: DRAFT_KEY,
          newValue: null,
          storageArea: window.localStorage,
        })
      );
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Reload saved copy' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Discard & Reload' }));

    await screen.findByText('Attach Receipt Photo or PDF');
    expect(notes.value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();

    await waitForDebounce();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
  });
});

describe('WorkbenchHeader meal voucher max 8 per purchase cap', () => {
  const SEEDED_ASSETS: FireflyAssetAccount[] = [
    {
      id: 1,
      name: 'Bank',
      current_balance: '200.00',
      asset_type: 'bank_account',
      active: true,
      is_exact_multiple: true,
      balance_discrepancy: 0,
    },
    {
      id: 2,
      name: 'Edenred',
      current_balance: '103.20',
      asset_type: 'meal_voucher',
      voucher_unit_value: 5.16,
      usable_vouchers: 20,
      active: true,
      is_exact_multiple: true,
      balance_discrepancy: 0,
    },
  ];

  const DRAFT_ITEM = {
    temp_id: 'item-1',
    product_id: 1,
    product_name: 'Groceries',
    quantity: 1,
    unit: 'pcs' as const,
    package_size: 1,
    paid_price: 100,
    regular_price: 100,
    is_discount: false,
    line_total: 100,
  };

  function WorkbenchStateProbe() {
    const { canSaveLocally, canPushToFirefly, maxVouchers, voucherLimitExceeded } =
      useReceiptWorkbench();
    return (
      <div
        data-testid="workbench-probe"
        data-can-save={String(canSaveLocally)}
        data-can-push={String(canPushToFirefly)}
        data-max-vouchers={String(maxVouchers)}
        data-voucher-exceeded={String(voucherLimitExceeded)}
      />
    );
  }

  function renderWithVoucherAssets() {
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.assetAccounts.all, SEEDED_ASSETS);
    return render(
      <AppQueryProvider client={client} disablePersistence>
        <ReceiptWorkbenchProvider>
          <WorkbenchHeader />
          <WorkbenchStateProbe />
        </ReceiptWorkbenchProvider>
      </AppQueryProvider>
    );
  }

  it('caps Voucher Count input and helper text at 8 per purchase when balance and total allow more', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        fireflyAccountId: 3,
        sourceAccountId: 1,
        paymentMode: 'split_vouchers',
        voucherAccountId: 2,
        voucherCount: 2,
        draftItems: [DRAFT_ITEM],
      })
    );
    renderWithVoucherAssets();

    expect(await screen.findByText('Voucher Count (0–8)')).toBeTruthy();
    expect(screen.getByText('20 in Firefly · 19 fit receipt · max 8 per purchase')).toBeTruthy();
    const input = screen.getByDisplayValue<HTMLInputElement>('2');
    expect(input.getAttribute('max')).toBe('8');
    fireEvent.change(input, { target: { value: '10' } });
    expect(input.value).toBe('8');
  });

  it('blocks local save and Firefly push for a restored draft exceeding 8 vouchers', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        fireflyAccountId: 3,
        sourceAccountId: 1,
        paymentMode: 'split_vouchers',
        voucherAccountId: 2,
        voucherCount: 10,
        draftItems: [DRAFT_ITEM],
      })
    );
    renderWithVoucherAssets();

    expect(
      await screen.findByText(
        'Selected 10 vouchers exceeds the allowed maximum (8). Lower voucher count before saving or pushing.'
      )
    ).toBeTruthy();
    const probe = screen.getByTestId('workbench-probe');
    expect(probe.getAttribute('data-max-vouchers')).toBe('8');
    expect(probe.getAttribute('data-voucher-exceeded')).toBe('true');
    expect(probe.getAttribute('data-can-save')).toBe('false');
    expect(probe.getAttribute('data-can-push')).toBe('false');
  });

  it('shows max 8 per purchase helper text even before selecting a voucher account', async () => {
    spyOn(storage, 'get').mockResolvedValue(undefined);
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        fireflyAccountId: 3,
        paymentMode: 'split_vouchers',
        voucherAccountId: null,
        draftItems: [DRAFT_ITEM],
      })
    );
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.assetAccounts.all, [
      ...SEEDED_ASSETS,
      {
        id: 3,
        name: 'Satispay Voucher',
        current_balance: '50.00',
        asset_type: 'meal_voucher',
        voucher_unit_value: 5.0,
        usable_vouchers: 10,
        active: true,
        is_exact_multiple: true,
        balance_discrepancy: 0,
      },
    ]);
    render(
      <AppQueryProvider client={client} disablePersistence>
        <ReceiptWorkbenchProvider>
          <WorkbenchHeader />
          <WorkbenchStateProbe />
        </ReceiptWorkbenchProvider>
      </AppQueryProvider>
    );

    expect(await screen.findByText('19 fit receipt · max 8 per purchase')).toBeTruthy();
  });
});

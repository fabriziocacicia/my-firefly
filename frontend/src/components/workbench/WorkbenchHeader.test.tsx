import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import * as storage from 'idb-keyval';
import { ReceiptWorkbenchProvider } from '../../context/ReceiptWorkbenchContext';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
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

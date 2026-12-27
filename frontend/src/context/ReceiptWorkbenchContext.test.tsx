import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as storage from 'idb-keyval';
import { AppQueryProvider, createTestQueryClient } from '../lib/queryClient';
import { queryKeys } from '../lib/queryKeys';
import {
  ATTACHMENT_VERSION_KEY,
  DRAFT_STORAGE_KEY,
  FILE_STORAGE_KEY,
  ReceiptWorkbenchProvider,
  useReceiptWorkbench,
} from './ReceiptWorkbenchContext';

const waitForDebounce = () =>
  act(() => new Promise<void>(resolve => setTimeout(resolve, 350)));

function createIdbFake(initialFile?: File | Blob) {
  let current: File | Blob | undefined = initialFile;
  const getSpy = spyOn(storage, 'get').mockImplementation(async key =>
    key === FILE_STORAGE_KEY ? current : undefined
  );
  const setSpy = spyOn(storage, 'set').mockImplementation(async (key, value) => {
    if (key === FILE_STORAGE_KEY) current = value as File | Blob;
  });
  const delSpy = spyOn(storage, 'del').mockImplementation(async key => {
    if (key === FILE_STORAGE_KEY) current = undefined;
  });
  return {
    getCurrent: () => current,
    setCurrent: (file: File | Blob | undefined) => {
      current = file;
    },
    getSpy,
    setSpy,
    delSpy,
  };
}

function WorkbenchProbe({ testId }: { testId: string }) {
  const ctx = useReceiptWorkbench();
  return (
    <div data-testid={testId}>
      <span data-testid={`${testId}-notes`}>{ctx.notes}</span>
      <span data-testid={`${testId}-receipt-id`}>{ctx.savedReceiptId ?? ''}</span>
      <span data-testid={`${testId}-issue`}>{ctx.draftIssue ?? ''}</span>
      <span data-testid={`${testId}-attachment-status`}>{ctx.attachmentStatus}</span>
      <span data-testid={`${testId}-file-name`}>{ctx.attachedFile?.name ?? ''}</span>
      <button
        type="button"
        data-testid={`${testId}-edit`}
        onClick={() => ctx.setNotes(`${testId}-edited`)}
      >
        Edit
      </button>
      <button
        type="button"
        data-testid={`${testId}-replace-same-name`}
        onClick={() =>
          ctx.setAttachedFile(new File([`${testId}-v2`], 'receipt.jpg', { type: 'image/jpeg' }))
        }
      >
        Replace
      </button>
      <button
        type="button"
        data-testid={`${testId}-remove-file`}
        onClick={() => ctx.setAttachedFile(null)}
      >
        Remove
      </button>
      <button
        type="button"
        data-testid={`${testId}-clear`}
        onClick={() => {
          const result = ctx.clearDraft();
          const el = document.getElementById(`${testId}-clear-result`);
          if (el) el.textContent = String(result);
        }}
      >
        Clear
      </button>
      <span id={`${testId}-clear-result`} data-testid={`${testId}-clear-result`} />
      <button
        type="button"
        data-testid={`${testId}-reload`}
        onClick={() => {
          void ctx.reloadStoredDraft().then(ok => {
            const el = document.getElementById(`${testId}-reload-result`);
            if (el) el.textContent = String(ok);
          });
        }}
      >
        Reload
      </button>
      <span id={`${testId}-reload-result`} data-testid={`${testId}-reload-result`} />
      <button
        type="button"
        data-testid={`${testId}-check`}
        onClick={() => ctx.checkForDraftConflict()}
      >
        Check
      </button>
      <span id={`${testId}-file-content`} data-testid={`${testId}-file-content`} />
      <button
        type="button"
        data-testid={`${testId}-read-file`}
        onClick={() => {
          const el = document.getElementById(`${testId}-file-content`);
          if (!ctx.attachedFile) {
            if (el) el.textContent = '';
            return;
          }
          void ctx.attachedFile.text().then(text => {
            if (el) el.textContent = text;
          });
        }}
      >
        ReadFile
      </button>
    </div>
  );
}

function renderTab(testId: string) {
  const client = createTestQueryClient();
  client.setQueryData(queryKeys.assetAccounts.all, []);
  return render(
    <AppQueryProvider client={client} disablePersistence>
      <ReceiptWorkbenchProvider>
        <WorkbenchProbe testId={testId} />
      </ReceiptWorkbenchProvider>
    </AppQueryProvider>
  );
}

beforeEach(() => {
  window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  window.localStorage.removeItem(ATTACHMENT_VERSION_KEY);
});

afterEach(() => {
  mock.restore();
  window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  window.localStorage.removeItem(ATTACHMENT_VERSION_KEY);
});

describe('ReceiptWorkbenchContext cross-tab draft and attachment protection', () => {
  it('detects attachment-only replacement with the same name and MIME type across tabs', async () => {
    const idb = createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Shared' }));

    renderTab('tabA');
    renderTab('tabB');

    await waitFor(() => {
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready');
      expect(screen.getByTestId('tabB-attachment-status').textContent).toBe('ready');
    });

    const beforeVersion = window.localStorage.getItem(ATTACHMENT_VERSION_KEY);
    fireEvent.click(screen.getByTestId('tabB-replace-same-name'));

    await waitFor(() => {
      expect(screen.getByTestId('tabB-attachment-status').textContent).toBe('ready');
      expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).not.toBe(beforeVersion);
    });
    expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).toBeTruthy();

    // Without dispatching a StorageEvent, Tab A's synchronous pre-flight detects divergence.
    fireEvent.click(screen.getByTestId('tabA-check'));
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');

    // Editing, replacing attachment, or clearing from stale Tab A must not touch storage.
    const setCallsAfterB = idb.setSpy.mock.calls.length;
    const delCallsAfterB = idb.delSpy.mock.calls.length;
    const draftBeforeA = window.localStorage.getItem(DRAFT_STORAGE_KEY);

    fireEvent.click(screen.getByTestId('tabA-edit'));
    await waitForDebounce();
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toBe(draftBeforeA);

    fireEvent.click(screen.getByTestId('tabA-replace-same-name'));
    expect(idb.setSpy.mock.calls.length).toBe(setCallsAfterB);
    expect(await (idb.getCurrent() as File).text()).toBe('tabB-v2');

    fireEvent.click(screen.getByTestId('tabA-clear'));
    expect(screen.getByTestId('tabA-clear-result').textContent).toBe('false');
    expect(idb.delSpy.mock.calls.length).toBe(delCallsAfterB);
    expect(screen.getByTestId('tabA-notes').textContent).toBe('tabA-edited');
    expect(screen.getByTestId('tabA-file-name').textContent).toBe('receipt.jpg');
  });

  it('flags conflict immediately when a StorageEvent arrives for the attachment version key', async () => {
    createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Shared' }));

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    window.localStorage.setItem(ATTACHMENT_VERSION_KEY, 'new-token-from-other-tab');
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: ATTACHMENT_VERSION_KEY,
          newValue: 'new-token-from-other-tab',
          storageArea: window.localStorage,
        })
      );
    });

    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');
  });

  it('keeps legacy single-tab drafts and raw Blob attachments readable without conflict', async () => {
    const idb = createIdbFake(new Blob(['legacy-bytes'], { type: 'image/png' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Legacy draft' }));
    expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).toBeNull();

    renderTab('single');
    await waitFor(() =>
      expect(screen.getByTestId('single-attachment-status').textContent).toBe('ready')
    );

    expect(screen.getByTestId('single-issue').textContent).toBe('');
    expect(screen.getByTestId('single-notes').textContent).toBe('Legacy draft');
    expect(screen.getByTestId('single-file-name').textContent).toBe('receipt-attachment');

    fireEvent.click(screen.getByTestId('single-edit'));
    await waitForDebounce();
    expect(screen.getByTestId('single-issue').textContent).toBe('');
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toContain('single-edited');

    fireEvent.click(screen.getByTestId('single-clear'));
    expect(screen.getByTestId('single-clear-result').textContent).toBe('true');
    await waitFor(() => expect(idb.getCurrent()).toBeUndefined());
  });

  it('detects legacy attachment removal across two tabs even when version key started null', async () => {
    createIdbFake(new File(['legacy'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Legacy shared' }));
    expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).toBeNull();

    renderTab('tabA');
    renderTab('tabB');
    await waitFor(() => {
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready');
      expect(screen.getByTestId('tabB-attachment-status').textContent).toBe('ready');
    });

    fireEvent.click(screen.getByTestId('tabB-remove-file'));
    await waitFor(() => {
      expect(screen.getByTestId('tabB-attachment-status').textContent).toBe('ready');
      expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('tabA-check'));
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');
  });

  it('protects a newer savedReceiptId from stale edits and stale clears', async () => {
    const idb = createIdbFake(new File(['keep'], 'receipt.pdf', { type: 'application/pdf' }));
    const base = { notes: 'Initial', fireflyAccountId: 3, storeName: 'Coop' };
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(base));

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    const newerDraft = JSON.stringify({ ...base, savedReceiptId: 12 });
    window.localStorage.setItem(DRAFT_STORAGE_KEY, newerDraft);

    fireEvent.click(screen.getByTestId('tabA-edit'));
    await waitForDebounce();
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');
    expect(JSON.parse(window.localStorage.getItem(DRAFT_STORAGE_KEY)!).savedReceiptId).toBe(12);

    fireEvent.click(screen.getByTestId('tabA-clear'));
    expect(screen.getByTestId('tabA-clear-result').textContent).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(DRAFT_STORAGE_KEY)!).savedReceiptId).toBe(12);
    expect(idb.getCurrent()).toBeDefined();
  });

  it('atomically reloads newer fields and attachment without triggering an autosave write', async () => {
    const idb = createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    const base = { notes: 'Old notes', savedReceiptId: null };
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(base));

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    const setItemSpy = spyOn(window.localStorage, 'setItem');
    const newer = JSON.stringify({ notes: 'New notes', savedReceiptId: 42 });
    window.localStorage.setItem(DRAFT_STORAGE_KEY, newer);
    window.localStorage.setItem(ATTACHMENT_VERSION_KEY, 'ver-2');
    idb.setCurrent(new File(['v2-content'], 'receipt.jpg', { type: 'image/jpeg' }));
    setItemSpy.mockClear();

    fireEvent.click(screen.getByTestId('tabA-check'));
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');

    fireEvent.click(screen.getByTestId('tabA-reload'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-reload-result').textContent).toBe('true')
    );
    expect(screen.getByTestId('tabA-issue').textContent).toBe('');
    expect(screen.getByTestId('tabA-notes').textContent).toBe('New notes');
    expect(screen.getByTestId('tabA-receipt-id').textContent).toBe('42');

    fireEvent.click(screen.getByTestId('tabA-read-file'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-file-content').textContent).toBe('v2-content')
    );

    await waitForDebounce();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('reloads a draft cleared by another tab without writing a blank draft back', async () => {
    const idb = createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Before clear' }));

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    const setItemSpy = spyOn(window.localStorage, 'setItem');
    window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    window.localStorage.setItem(ATTACHMENT_VERSION_KEY, 'cleared-token');
    idb.setCurrent(undefined);
    setItemSpy.mockClear();

    fireEvent.click(screen.getByTestId('tabA-reload'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-reload-result').textContent).toBe('true')
    );
    expect(screen.getByTestId('tabA-notes').textContent).toBe('');
    expect(screen.getByTestId('tabA-file-name').textContent).toBe('');
    expect(screen.getByTestId('tabA-issue').textContent).toBe('');

    await waitForDebounce();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toBeNull();
  });

  it('keeps unsaved edits, conflict lock, and attachment visible when IndexedDB fails during reload', async () => {
    const idb = createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Local notes' }));
    spyOn(console, 'error').mockImplementation(() => {});

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    fireEvent.click(screen.getByTestId('tabA-edit'));
    idb.getSpy.mockRejectedValueOnce(new Error('IDB read failed'));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Other tab' }));
    fireEvent.click(screen.getByTestId('tabA-check'));
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');

    fireEvent.click(screen.getByTestId('tabA-reload'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-reload-result').textContent).toBe('false')
    );
    expect(screen.getByTestId('tabA-issue').textContent).toBe('conflict');
    expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready');
    expect(screen.getByTestId('tabA-notes').textContent).toBe('tabA-edited');
    expect(screen.getByTestId('tabA-file-name').textContent).toBe('receipt.jpg');
  });

  it('does not flag a false conflict when the same tab edits notes during a slow attachment write', async () => {
    const deferredSet = Promise.withResolvers<void>();
    const idb = createIdbFake(undefined);
    idb.setSpy.mockReturnValueOnce(deferredSet.promise);
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Initial' }));

    renderTab('single');
    await waitFor(() =>
      expect(screen.getByTestId('single-attachment-status').textContent).toBe('ready')
    );

    fireEvent.click(screen.getByTestId('single-replace-same-name'));
    expect(screen.getByTestId('single-attachment-status').textContent).toBe('saving');

    // Same tab edits and persists to localStorage while IndexedDB write is still in flight.
    fireEvent.click(screen.getByTestId('single-edit'));
    await waitForDebounce();
    expect(window.localStorage.getItem(DRAFT_STORAGE_KEY)).toContain('single-edited');

    await act(async () => {
      deferredSet.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId('single-attachment-status').textContent).toBe('ready')
    );
    expect(screen.getByTestId('single-issue').textContent).toBe('');
    expect(window.localStorage.getItem(ATTACHMENT_VERSION_KEY)).toBeTruthy();
  });

  it('retries once when localStorage mutates mid-reload and succeeds with the consistent pair', async () => {
    const idb = createIdbFake(new File(['v1'], 'receipt.jpg', { type: 'image/jpeg' }));
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Initial' }));

    renderTab('tabA');
    await waitFor(() =>
      expect(screen.getByTestId('tabA-attachment-status').textContent).toBe('ready')
    );

    let attempt = 0;
    idb.getSpy.mockImplementation(async key => {
      if (key !== FILE_STORAGE_KEY) return undefined;
      attempt += 1;
      if (attempt === 1) {
        // Simulate another tab writing right as the first IDB read completes.
        window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Final' }));
        window.localStorage.setItem(ATTACHMENT_VERSION_KEY, 'ver-final');
        return new File(['stale'], 'receipt.jpg', { type: 'image/jpeg' });
      }
      return new File(['final-bytes'], 'receipt.jpg', { type: 'image/jpeg' });
    });

    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ notes: 'Mid' }));
    window.localStorage.setItem(ATTACHMENT_VERSION_KEY, 'ver-mid');

    fireEvent.click(screen.getByTestId('tabA-reload'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-reload-result').textContent).toBe('true')
    );
    expect(attempt).toBe(2);
    expect(screen.getByTestId('tabA-notes').textContent).toBe('Final');
    expect(screen.getByTestId('tabA-issue').textContent).toBe('');

    fireEvent.click(screen.getByTestId('tabA-read-file'));
    await waitFor(() =>
      expect(screen.getByTestId('tabA-file-content').textContent).toBe('final-bytes')
    );
  });
});

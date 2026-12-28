import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import * as storage from 'idb-keyval';
import { notifySessionExpired, resetSessionExpiredForTests } from '../../api/client';
import { ReceiptWorkbenchProvider } from '../../context/ReceiptWorkbenchContext';
import { AppQueryProvider, createTestQueryClient } from '../../lib/queryClient';
import { queryKeys } from '../../lib/queryKeys';
import { SessionExpiredBanner } from './SessionExpiredBanner';

afterEach(() => {
  mock.restore();
  resetSessionExpiredForTests();
  window.localStorage.removeItem('firefly_receipt_draft');
  window.localStorage.removeItem('firefly_receipt_attachment_version');
});

describe('SessionExpiredBanner', () => {
  it('stays hidden until session expires, preserves drafts, and invokes reload on click', () => {
    window.localStorage.setItem('firefly_receipt_draft', JSON.stringify({ notes: 'Keep me' }));
    const onReload = mock(() => {});

    spyOn(storage, 'get').mockResolvedValue(undefined);
    const client = createTestQueryClient();
    client.setQueryData(queryKeys.assetAccounts.all, []);
    render(
      <AppQueryProvider client={client} disablePersistence>
        <ReceiptWorkbenchProvider>
          <SessionExpiredBanner onReload={onReload} />
        </ReceiptWorkbenchProvider>
      </AppQueryProvider>
    );
    expect(screen.queryByRole('alert') === null).toBe(true);

    act(() => {
      notifySessionExpired();
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Your session has expired');
    expect(alert.textContent).toContain('Local receipt drafts and attachments are preserved');
    expect(window.localStorage.getItem('firefly_receipt_draft')).toContain('Keep me');

    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});

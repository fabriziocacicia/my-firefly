import { afterEach, describe, expect, it, mock } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { notifySessionExpired, resetSessionExpiredForTests } from '../../api/client';
import { SessionExpiredBanner } from './SessionExpiredBanner';

afterEach(() => {
  resetSessionExpiredForTests();
  window.localStorage.removeItem('firefly_receipt_draft');
});

describe('SessionExpiredBanner', () => {
  it('stays hidden until session expires, preserves drafts, and invokes reload on click', () => {
    window.localStorage.setItem('firefly_receipt_draft', JSON.stringify({ notes: 'Keep me' }));
    const onReload = mock(() => {});

    render(<SessionExpiredBanner onReload={onReload} />);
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

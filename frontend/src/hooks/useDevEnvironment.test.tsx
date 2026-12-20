import React from 'react';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EnvironmentStatus } from '../types';
import {
  computeRemainingSeconds,
  formatCountdown,
  useDevEnvironment,
} from './useDevEnvironment';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const Harness: React.FC = () => {
  const {
    isDev,
    writesEnabled,
    autoRelockMinutes,
    remainingSeconds,
    isSubmitting,
    error,
    clearError,
    toggleWrites,
  } = useDevEnvironment();

  return (
    <div>
      <span data-testid="is-dev">{String(isDev)}</span>
      <span data-testid="writes-enabled">{String(writesEnabled)}</span>
      <span data-testid="auto-relock">{String(autoRelockMinutes)}</span>
      <span data-testid="countdown">{formatCountdown(remainingSeconds)}</span>
      <span data-testid="is-submitting">{String(isSubmitting)}</span>
      {error && <span role="alert">{error}</span>}
      <button type="button" onClick={toggleWrites} disabled={isSubmitting}>
        Toggle Writes
      </button>
      <button type="button" onClick={clearError}>
        Clear Error
      </button>
    </div>
  );
};

describe('useDevEnvironment helpers', () => {
  it('computes remaining seconds and formats countdown as MM:SS', () => {
    const baseMs = Date.parse('2026-12-19T12:00:00.000Z');

    expect(computeRemainingSeconds(null, baseMs)).toBe(0);
    expect(computeRemainingSeconds('not-a-date', baseMs)).toBe(0);
    expect(computeRemainingSeconds('2026-12-19T11:59:50.000Z', baseMs)).toBe(0);
    expect(computeRemainingSeconds('2026-12-19T12:00:01.100Z', baseMs)).toBe(2);

    expect(formatCountdown(900)).toBe('15:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-3)).toBe('00:00');
  });
});

describe('useDevEnvironment', () => {
  beforeEach(() => {
    document.title = 'Firefly Companion Hub';
  });

  afterEach(() => {
    cleanup();
    const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
    if (maybeSpy.mockRestore) {
      maybeSpy.mockRestore();
    }
    document.title = 'Firefly Companion Hub';
  });

  it('stays disabled and preserves title in prod mode', async () => {
    const prodStatus: EnvironmentStatus = {
      app_env: 'prod',
      firefly_writes_enabled: true,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(prodStatus));

    render(<Harness />);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('is-dev').textContent).toBe('false');
    expect(screen.getByTestId('writes-enabled').textContent).toBe('false');
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('stays unobtrusive when initial environment fetch fails', async () => {
    spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network down'));

    render(<Harness />);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('is-dev').textContent).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('enables dev read-only state and prefixes document.title, restoring it on unmount', async () => {
    const devStatus: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(devStatus));

    const { unmount } = render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('is-dev').textContent).toBe('true');
    });

    expect(screen.getByTestId('writes-enabled').textContent).toBe('false');
    expect(screen.getByTestId('auto-relock').textContent).toBe('15');
    expect(document.title).toBe('[DEV] Firefly Companion Hub');

    unmount();
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('toggles writes on with live countdown and off back to read-only', async () => {
    const initialStatus: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };
    const unlockedStatus: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: true,
      firefly_writes_expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      auto_relock_minutes: 15,
    };

    const recordedCalls: Array<{ url: string; method: string; body: string | null }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : null;
      recordedCalls.push({ url, method, body });

      if (url === '/api/v1/environment' && method === 'GET') {
        return jsonResponse(initialStatus);
      }
      if (url === '/api/v1/environment/firefly-writes' && method === 'PUT') {
        const parsed = body ? JSON.parse(body) : {};
        return jsonResponse(parsed.enabled ? unlockedStatus : initialStatus);
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('is-dev').textContent).toBe('true');
    });

    const toggleBtn = screen.getByRole('button', { name: 'Toggle Writes' });
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(screen.getByTestId('writes-enabled').textContent).toBe('true');
    });
    expect(screen.getByTestId('countdown').textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(screen.getByTestId('countdown').textContent).not.toBe('00:00');

    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(screen.getByTestId('writes-enabled').textContent).toBe('false');
    });
    expect(screen.getByTestId('countdown').textContent).toBe('00:00');

    expect(recordedCalls).toEqual([
      { url: '/api/v1/environment', method: 'GET', body: null },
      {
        url: '/api/v1/environment/firefly-writes',
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      },
      {
        url: '/api/v1/environment/firefly-writes',
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      },
    ]);
  });

  it('resyncs status when unlocked countdown has expired', async () => {
    const expiredUnlocked: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: true,
      firefly_writes_expires_at: new Date(Date.now() - 1000).toISOString(),
      auto_relock_minutes: 15,
    };
    const relocked: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    let getCount = 0;
    spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/environment') {
        getCount += 1;
        return jsonResponse(getCount === 1 ? expiredUnlocked : relocked);
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('is-dev').textContent).toBe('true');
      expect(screen.getByTestId('writes-enabled').textContent).toBe('false');
    });
    expect(getCount).toBe(2);
  });

  it('retries status sync when server still reports writes enabled past client 00:00', async () => {
    const expiredUnlocked: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: true,
      firefly_writes_expires_at: new Date(Date.now() - 500).toISOString(),
      auto_relock_minutes: 15,
    };
    const relocked: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    let getCount = 0;
    spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/v1/environment') {
        getCount += 1;
        // 1st: initial load (expired on client clock)
        // 2nd: first 00:00 poll still sees unlocked due to server/client skew
        // 3rd: next 1s interval tick sees server relocked
        return jsonResponse(getCount < 3 ? expiredUnlocked : relocked);
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    render(<Harness />);

    await waitFor(
      () => {
        expect(screen.getByTestId('is-dev').textContent).toBe('true');
        expect(screen.getByTestId('writes-enabled').textContent).toBe('false');
      },
      { timeout: 2500 }
    );
    expect(getCount).toBeGreaterThanOrEqual(3);
  });

  it('exposes API error on toggle failure, resets submitting, and clears error via clearError', async () => {
    const devStatus: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      if (url === '/api/v1/environment' && method === 'GET') {
        return jsonResponse(devStatus);
      }
      if (url === '/api/v1/environment/firefly-writes' && method === 'PUT') {
        return jsonResponse({ detail: 'Backend unreachable' }, 500);
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('is-dev').textContent).toBe('true');
    });

    const toggleBtn = screen.getByRole('button', { name: 'Toggle Writes' }) as HTMLButtonElement;
    fireEvent.click(toggleBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Backend unreachable');
    expect(screen.getByTestId('is-submitting').textContent).toBe('false');
    expect(toggleBtn.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Clear Error' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

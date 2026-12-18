import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EnvironmentStatus } from '../types';
import { DevEnvironmentBanner, formatCountdown } from './DevEnvironmentBanner';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('DevEnvironmentBanner', () => {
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

  it('formats countdown seconds as MM:SS', () => {
    expect(formatCountdown(900)).toBe('15:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(-3)).toBe('00:00');
  });

  it('renders nothing and preserves title in prod mode', async () => {
    const prodStatus: EnvironmentStatus = {
      app_env: 'prod',
      firefly_writes_enabled: true,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(prodStatus));

    const { container } = render(<DevEnvironmentBanner />);

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    expect(container.firstChild).toBeNull();
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('shows read-only banner and [DEV] title in dev mode, restoring title on unmount', async () => {
    const devStatus: EnvironmentStatus = {
      app_env: 'dev',
      firefly_writes_enabled: false,
      firefly_writes_expires_at: null,
      auto_relock_minutes: 15,
    };

    spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(devStatus));

    const { unmount } = render(<DevEnvironmentBanner />);

    await screen.findByText('Firefly: Read-Only');
    expect(screen.getByText('DEV')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enable Writes (15m)' })).toBeTruthy();
    expect(document.title).toBe('[DEV] Firefly Companion Hub');

    unmount();
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('toggles writes on with live countdown and locks immediately when clicked', async () => {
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

    render(<DevEnvironmentBanner />);

    const enableBtn = await screen.findByRole('button', { name: 'Enable Writes (15m)' });
    fireEvent.click(enableBtn);

    await screen.findByText('Firefly: WRITES ENABLED');
    expect(screen.getByTestId('dev-writes-countdown').textContent).toMatch(/^\d{2}:\d{2}$/);
    const lockBtn = screen.getByRole('button', { name: 'Lock Now' });

    fireEvent.click(lockBtn);
    await screen.findByText('Firefly: Read-Only');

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

    render(<DevEnvironmentBanner />);

    await screen.findByText('Firefly: Read-Only');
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

    render(<DevEnvironmentBanner />);

    await waitFor(
      () => {
        expect(screen.getByText('Firefly: Read-Only')).toBeTruthy();
      },
      { timeout: 2500 }
    );
    expect(getCount).toBeGreaterThanOrEqual(3);
  });

  it('shows inline error and re-enables button if toggle fails', async () => {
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

    render(<DevEnvironmentBanner />);

    const enableBtn = await screen.findByRole('button', { name: 'Enable Writes (15m)' });
    fireEvent.click(enableBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Backend unreachable');
    expect((screen.getByRole('button', { name: 'Enable Writes (15m)' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

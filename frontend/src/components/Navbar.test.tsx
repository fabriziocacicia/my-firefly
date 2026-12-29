import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EnvironmentStatus } from '../types';
import { Navbar } from './Navbar';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockNavbarFetch(options: {
  env: EnvironmentStatus;
  firefly?: { connected: boolean; version?: string };
  onToggle?: (enabled: boolean) => Response | Promise<Response>;
}) {
  const firefly = options.firefly ?? { connected: true, version: '6.1.0' };
  const calls: Array<{ url: string; method: string; body: string | null }> = [];

  spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : null;
    calls.push({ url, method, body });

    if (url === '/api/v1/environment' && method === 'GET') {
      return jsonResponse(options.env);
    }
    if (url === '/api/v1/firefly/status' && method === 'GET') {
      return jsonResponse(firefly);
    }
    if (url === '/api/v1/environment/firefly-writes' && method === 'PUT') {
      const parsed = body ? (JSON.parse(body) as { enabled: boolean }) : { enabled: false };
      if (options.onToggle) {
        return options.onToggle(parsed.enabled);
      }
      return jsonResponse({
        ...options.env,
        firefly_writes_enabled: parsed.enabled,
        firefly_writes_expires_at: parsed.enabled
          ? new Date(Date.now() + 15 * 60 * 1000).toISOString()
          : null,
      });
    }
    throw new Error(`Unexpected fetch ${method} ${url}`);
  });

  return calls;
}

describe('Navbar', () => {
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

  it('keeps prod mode visually unchanged', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    await screen.findByText('Firefly 6.1.0');
    expect(screen.getByText('Companion')).toBeTruthy();
    expect(screen.queryByText('DEV')).toBeNull();
    expect(screen.queryByRole('button', { name: /Read-Only/i })).toBeNull();

    const workbenchBtn = screen.getByRole('button', { name: /Receipt Workbench/i });
    expect(workbenchBtn.className).toContain('bg-blue-50');
    expect(workbenchBtn.className).toContain('text-blue-700');
    expect(document.title).toBe('Firefly Companion Hub');
  });

  it('renders amber dev read-only chrome while keeping Music Orders rose', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    const { rerender } = render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    const header = screen.getByRole('banner');
    expect(header.className).toContain('border-t-amber-400');

    expect(screen.queryByText('Companion')).toBeNull();
    expect(screen.getAllByText('DEV').length).toBeGreaterThanOrEqual(1);
    expect(document.title).toBe('[DEV] Firefly Companion Hub');

    const workbenchBtn = screen.getByRole('button', { name: /Receipt Workbench/i });
    expect(workbenchBtn.className).toContain('bg-amber-50');
    expect(workbenchBtn.className).toContain('text-amber-900');

    rerender(<Navbar activeTab="music-orders" onTabChange={() => {}} />);
    const musicBtn = screen.getByRole('button', { name: /Music Orders/i });
    expect(musicBtn.className).toContain('bg-rose-50');
    expect(musicBtn.className).toContain('text-rose-700');
  });

  it('opens popover with connected Firefly status and closes on Escape (restoring focus) and outside click', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Development Firefly controls' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    await waitFor(() => {
      expect(document.activeElement).toBe(dialog);
    });
    expect(within(dialog).getByText('Firefly 6.1.0')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Enable Writes (15m)' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Development Firefly controls' })).toBeNull();
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Development Firefly controls' })).toBeTruthy();

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    fireEvent.click(document.body);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Development Firefly controls' })).toBeNull();
    });

    fireEvent.click(trigger);
    const reopenedDialog = screen.getByRole('dialog', { name: 'Development Firefly controls' });
    await waitFor(() => {
      expect(document.activeElement).toBe(reopenedDialog);
    });
    const insideGuards = document.querySelectorAll<HTMLElement>(
      '[data-base-ui-focus-guard][data-type="inside"]'
    );
    expect(insideGuards.length).toBeGreaterThan(0);
    fireEvent.focus(insideGuards[insideGuards.length - 1], { relatedTarget: reopenedDialog });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Development Firefly controls' })).toBeNull();
    });
  });

  it('shows Firefly Offline inside the dev popover when disconnected', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: false },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Firefly Offline/i });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Development Firefly controls' });
    await within(dialog).findByText('Firefly Offline');
  });

  it('toggles writes on with rose chrome and live countdown pill, then locks immediately', async () => {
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

    const calls = mockNavbarFetch({
      env: initialStatus,
      onToggle: (enabled) => jsonResponse(enabled ? unlockedStatus : initialStatus),
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: 'Enable Writes (15m)' }));

    const lockBtn = await screen.findByRole('button', { name: 'Lock Now' });
    const header = screen.getByRole('banner');
    expect(header.className).toContain('border-t-rose-500');
    expect(screen.getByTestId('dev-writes-countdown').textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(screen.getByRole('status').textContent).toContain('Firefly writes enabled');

    fireEvent.click(lockBtn);

    await screen.findByRole('button', { name: 'Enable Writes (15m)' });
    expect(header.className).toContain('border-t-amber-400');
    expect(screen.queryByTestId('dev-writes-countdown')).toBeNull();
    expect(screen.getByRole('button', { name: /Read-Only/i })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Read-only mode active');

    const putCalls = calls.filter((c) => c.method === 'PUT');
    expect(putCalls).toEqual([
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

  it('shows inline error in popover on toggle failure, re-enables button, and clears error on close', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      onToggle: () => jsonResponse({ detail: 'Backend unreachable' }, 500),
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    fireEvent.click(trigger);

    const enableBtn = screen.getByRole('button', { name: 'Enable Writes (15m)' }) as HTMLButtonElement;
    fireEvent.click(enableBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Backend unreachable');
    expect(enableBtn.getAttribute('aria-disabled')).toBe('false');

    // Close via Escape and reopen -> stale error cleared
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });

    // Trigger another error, then close via trigger click -> clears error cleanly without React warning
    fireEvent.click(screen.getByRole('button', { name: 'Enable Writes (15m)' }));
    await screen.findByRole('alert');
    fireEvent.click(trigger);
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('labels the navigation landmark, pads it horizontally, and configures inset focus rings', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(nav.className).toContain('px-1');

    const buttons = within(nav).getAllByRole('button');
    expect(buttons).toHaveLength(5);
    for (const btn of buttons) {
      expect(btn.className).toContain('focus-visible:ring-2');
      expect(btn.className).toContain('focus-visible:ring-inset');
    }

    const icons = nav.querySelectorAll('svg');
    expect(icons.length).toBe(5);
    for (const icon of icons) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('exposes aria-current="page" only on the active tab including legacy stores alias', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    const cases: Array<{ tab: Parameters<typeof Navbar>[0]['activeTab']; label: RegExp }> = [
      { tab: 'workbench', label: /Receipt Workbench/i },
      { tab: 'accounts-and-chains', label: /Accounts & Chains/i },
      { tab: 'stores', label: /Accounts & Chains/i },
      { tab: 'catalog', label: /Products & Prices/i },
      { tab: 'workflows', label: /Quick Workflows/i },
      { tab: 'music-orders', label: /Music Orders/i },
    ];

    const { rerender } = render(<Navbar activeTab={cases[0].tab} onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    for (const { tab, label } of cases) {
      rerender(<Navbar activeTab={tab} onTabChange={() => {}} />);
      const nav = screen.getByRole('navigation', { name: 'Main navigation' });
      const activeBtn = within(nav).getByRole('button', { name: label });
      expect(activeBtn.getAttribute('aria-current')).toBe('page');

      const otherButtons = within(nav)
        .getAllByRole('button')
        .filter((btn) => btn !== activeBtn);
      for (const other of otherButtons) {
        expect(other.getAttribute('aria-current')).toBeNull();
      }
    }
  });

  it('hides decorative icons in prod status pills and keeps offline label accessible on mobile', async () => {
    mockNavbarFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);
    const connectedText = await screen.findByText('Firefly 6.1.0');
    const connectedPill = connectedText.closest('div')!;
    const connectedIcon = connectedPill.querySelector('svg');
    expect(connectedIcon?.getAttribute('aria-hidden')).toBe('true');

    cleanup();
    const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
    maybeSpy.mockRestore?.();

    mockNavbarFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: false },
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);
    const offlineText = await screen.findByText('Firefly Offline');
    expect(offlineText.className).toContain('sr-only');
    expect(offlineText.className).toContain('sm:not-sr-only');
    expect(offlineText.className).not.toContain('hidden');

    const offlinePill = offlineText.closest('div')!;
    const offlineIcon = offlinePill.querySelector('svg');
    expect(offlineIcon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('uses WCAG AA contrast on the prod loading indicator', async () => {
    let resolveStatus!: (res: Response) => void;
    const pendingStatus = new Promise<Response>((resolve) => {
      resolveStatus = resolve;
    });

    spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      if (url === '/api/v1/environment' && method === 'GET') {
        return jsonResponse({
          app_env: 'prod',
          firefly_writes_enabled: true,
          firefly_writes_expires_at: null,
          auto_relock_minutes: 15,
        });
      }
      if (url === '/api/v1/firefly/status' && method === 'GET') {
        return pendingStatus;
      }
      throw new Error(`Unexpected fetch ${method} ${url}`);
    });

    render(<Navbar activeTab="workbench" onTabChange={() => {}} />);
    const loading = screen.getByText('...');
    expect(loading.className).toContain('text-slate-500');
    expect(loading.className).not.toContain('text-slate-400');

    resolveStatus(jsonResponse({ connected: true, version: '6.1.0' }));
    await screen.findByText('Firefly 6.1.0');
  });
});

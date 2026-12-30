import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  FireflySyncJobsContext,
  type FireflySyncJobsContextValue,
} from '../../context/FireflySyncJobsContext';
import { mockViewport } from '../../test/testUtils';
import * as viewport from '../../lib/viewport';
import type { EnvironmentStatus, FireflySyncJob } from '../../types';
import { AppShell } from './AppShell';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockShellFetch(options: {
  env: EnvironmentStatus;
  firefly?: { connected: boolean; version?: string };
  onToggle?: (enabled: boolean) => Response | Promise<Response>;
  syncJobs?: FireflySyncJob[];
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
    if (url.startsWith('/api/v1/firefly-sync/jobs') && method === 'GET') {
      return jsonResponse(options.syncJobs ?? []);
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

describe('AppShell (desktop)', () => {
  let restoreViewport: (() => void) | undefined;

  beforeEach(() => {
    document.title = 'Firefly Companion Hub';
    window.localStorage.removeItem('firefly_sidebar_collapsed');
    restoreViewport = mockViewport({ width: 1440, height: 900, coarsePointer: false });
  });

  afterEach(() => {
    cleanup();
    restoreViewport?.();
    restoreViewport = undefined;
    window.localStorage.removeItem('firefly_sidebar_collapsed');
    const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
    if (maybeSpy.mockRestore) {
      maybeSpy.mockRestore();
    }
    document.title = 'Firefly Companion Hub';
  });

  it('keeps prod mode visually unchanged', async () => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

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
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    const { rerender } = render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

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

    rerender(<AppShell activeTab="music-orders" onTabChange={() => {}} />);
    const musicBtn = screen.getByRole('button', { name: /Music Orders/i });
    expect(musicBtn.className).toContain('bg-rose-50');
    expect(musicBtn.className).toContain('text-rose-700');
  });

  it('opens popover with connected Firefly status and closes on Escape (restoring focus), outside click, and focus guard', async () => {
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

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
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: false },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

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

    const calls = mockShellFetch({
      env: initialStatus,
      onToggle: (enabled) => jsonResponse(enabled ? unlockedStatus : initialStatus),
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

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

  it('keeps a pending DEV write toggle open until the response can be shown', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      onToggle: () => pending,
    });
    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    fireEvent.click(trigger);
    const enable = screen.getByRole('button', { name: 'Enable Writes (15m)' });
    fireEvent.click(enable);
    expect(enable.getAttribute('aria-busy')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    fireEvent.click(document.body);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    finish(jsonResponse({ detail: 'Backend unreachable' }, 500));
    expect((await screen.findByRole('alert')).textContent).toContain('Backend unreachable');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
  });

  it('shows inline error in popover on toggle failure, re-enables button, and clears error on close', async () => {
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      onToggle: () => jsonResponse({ detail: 'Backend unreachable' }, 500),
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);

    const trigger = await screen.findByRole('button', { name: /Read-Only/i });
    fireEvent.click(trigger);

    const enableBtn = screen.getByRole('button', { name: 'Enable Writes (15m)' }) as HTMLButtonElement;
    fireEvent.click(enableBtn);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Backend unreachable');
    expect(enableBtn.getAttribute('aria-disabled')).toBe('false');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Development Firefly controls' })).toBeNull();
    });
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Enable Writes (15m)' }));
    await screen.findByRole('alert');
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Development Firefly controls' })).toBeNull();
    });
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('labels a single navigation landmark with 6 desktop buttons and inset focus rings', async () => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    const navs = screen.getAllByRole('navigation', { name: 'Main navigation' });
    expect(navs).toHaveLength(1);
    const nav = navs[0];

    const buttons = within(nav).getAllByRole('button');
    expect(buttons).toHaveLength(6);
    for (const btn of buttons) {
      expect(btn.className).toContain('focus-visible:ring-2');
      expect(btn.className).toContain('focus-visible:ring-inset');
    }

    const icons = nav.querySelectorAll('svg');
    expect(icons.length).toBe(6);
    for (const icon of icons) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('exposes aria-current="page" only on the active tab including legacy stores alias', async () => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    const cases: Array<{ tab: Parameters<typeof AppShell>[0]['activeTab']; label: RegExp }> = [
      { tab: 'al-volo', label: /Al Volo/i },
      { tab: 'workbench', label: /Receipt Workbench/i },
      { tab: 'accounts-and-chains', label: /Accounts & Chains/i },
      { tab: 'stores', label: /Accounts & Chains/i },
      { tab: 'catalog', label: /Products & Prices/i },
      { tab: 'workflows', label: /Quick Workflows/i },
      { tab: 'music-orders', label: /Music Orders/i },
    ];

    const { rerender } = render(<AppShell activeTab={cases[0].tab} onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    for (const { tab, label } of cases) {
      rerender(<AppShell activeTab={tab} onTabChange={() => {}} />);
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

  it('hides decorative icons in prod status pills and keeps offline label accessible', async () => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: true, version: '6.1.0' },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    const connectedText = await screen.findByText('Firefly 6.1.0');
    const connectedPill = connectedText.closest('div')!;
    const connectedIcon = connectedPill.querySelector('svg');
    expect(connectedIcon?.getAttribute('aria-hidden')).toBe('true');

    cleanup();
    const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
    maybeSpy.mockRestore?.();

    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      firefly: { connected: false },
    });

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    const offlineText = await screen.findByText('Firefly Offline');
    expect(offlineText.className).toContain('sr-only');
    expect(offlineText.className).toContain('sm:not-sr-only');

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

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    const loading = screen.getByText('...');
    expect(loading.className).toContain('text-slate-500');
    expect(loading.className).not.toContain('text-slate-400');

    resolveStatus(jsonResponse({ connected: true, version: '6.1.0' }));
    await screen.findByText('Firefly 6.1.0');
  });

  it('collapses sidebar to w-16 icon rail at 768x800 without toggle', async () => {
    restoreViewport?.();
    restoreViewport = mockViewport({ width: 768, height: 800, coarsePointer: false });

    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    render(<AppShell activeTab="catalog" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(sidebar.className).toContain('w-16');
    expect(screen.queryByRole('button', { name: /Collapse sidebar|Expand sidebar/i })).toBeNull();
  });

  it('persists sidebar collapse preference in localStorage at 1440x900', async () => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    const { unmount } = render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(sidebar.className).toContain('w-[220px]');

    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(sidebar.className).toContain('w-16');
    expect(window.localStorage.getItem('firefly_sidebar_collapsed')).toBe('true');

    unmount();

    render(<AppShell activeTab="workbench" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');
    expect(screen.getByRole('complementary', { name: 'Sidebar' }).className).toContain('w-16');

    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByRole('complementary', { name: 'Sidebar' }).className).toContain('w-[220px]');
    expect(window.localStorage.getItem('firefly_sidebar_collapsed')).toBe('false');
  });

  it('treats 956x440 fine pointer as desktop icon rail', async () => {
    restoreViewport?.();
    restoreViewport = mockViewport({ width: 956, height: 440, coarsePointer: false });

    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    render(<AppShell activeTab="catalog" onTabChange={() => {}} />);
    await screen.findByText('Firefly 6.1.0');

    expect(screen.getByRole('complementary', { name: 'Sidebar' }).className).toContain('w-16');
    expect(screen.queryByRole('button', { name: 'Altro' })).toBeNull();
  });
});

describe('AppShell (mobile)', () => {
  let restoreViewport: (() => void) | undefined;

  beforeEach(() => {
    document.title = 'Firefly Companion Hub';
  });

  afterEach(() => {
    cleanup();
    restoreViewport?.();
    restoreViewport = undefined;
    const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
    if (maybeSpy.mockRestore) {
      maybeSpy.mockRestore();
    }
    document.title = 'Firefly Companion Hub';
  });

  it('renders 4-tab bottom bar at 440x956 portrait with no prod header banner', async () => {
    restoreViewport = mockViewport({ width: 440, height: 956, coarsePointer: true });
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    const selected: string[] = [];
    render(<AppShell activeTab="al-volo" onTabChange={(tab) => selected.push(tab)} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    expect(screen.queryByRole('banner')).toBeNull();

    const navs = screen.getAllByRole('navigation', { name: 'Main navigation' });
    expect(navs).toHaveLength(1);
    const nav = navs[0];
    expect(within(nav).getAllByRole('button')).toHaveLength(4);
    expect(within(nav).getByRole('button', { name: 'Al Volo' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(within(nav).getByRole('button', { name: 'Catalogo' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Conti' }));
    expect(selected).toEqual(['catalog', 'accounts-and-chains']);
  });

  it('treats 956x440 coarse pointer as mobile shell and shows DEV top banner in dev mode', async () => {
    restoreViewport = mockViewport({ width: 956, height: 440, coarsePointer: true });
    mockShellFetch({
      env: {
        app_env: 'dev',
        firefly_writes_enabled: false,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    render(<AppShell activeTab="catalog" onTabChange={() => {}} />);

    const banner = await screen.findByRole('banner');
    expect(banner.className).toContain('border-t-amber-400');
    expect(screen.getByRole('button', { name: /Read-Only/i })).toBeTruthy();

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(nav).getAllByRole('button')).toHaveLength(4);
  });

  it('opens Altro drawer with secondary navigation, sync badges, and Sync History drawer', async () => {
    restoreViewport = mockViewport({ width: 440, height: 956, coarsePointer: true });
    const fakeSyncJob: FireflySyncJob = {
      id: 42,
      job_type: 'link_backlog',
      status: 'failed',
      total_transactions: 1,
      processed_transactions: 1,
      succeeded_count: 0,
      failed_count: 1,
      error_message: 'Timeout',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
      syncJobs: [fakeSyncJob],
    });

    const syncContext: FireflySyncJobsContextValue = {
      jobs: [fakeSyncJob],
      activeJobs: [],
      jobsByProductId: {},
      hasActiveJobs: false,
      unacknowledgedErrorCount: 1,
      isDismissingAll: false,
      refreshJobs: async () => {},
      registerJob: () => {},
      dismissJob: async () => {},
      dismissAllJobs: async () => {},
      subscribe: () => () => {},
    };

    const selected: string[] = [];
    render(
      <FireflySyncJobsContext.Provider value={syncContext}>
        <AppShell activeTab="music-orders" onTabChange={(tab) => selected.push(tab)} />
      </FireflySyncJobsContext.Provider>
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const altroBtn = within(nav).getByRole('button', { name: /Altro/i });
    expect(altroBtn.className).toContain('bg-blue-50/80');
    expect(within(altroBtn).getByText('1')).toBeTruthy();
    expect(altroBtn.textContent).toContain('1 sync error');

    fireEvent.click(altroBtn);

    const sheet = await screen.findByRole('dialog', { name: 'More Sections & Tools' });
    expect(within(sheet).getByRole('button', { name: /Music Orders/i }).getAttribute('aria-current')).toBe('page');
    expect(within(sheet).getByText('1 error')).toBeTruthy();

    fireEvent.click(within(sheet).getByRole('button', { name: /Abbonamenti & Workflows/i }));
    expect(selected).toEqual(['workflows']);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'More Sections & Tools' })).toBeNull();
    });

    fireEvent.click(altroBtn);
    const reopened = await screen.findByRole('dialog', { name: 'More Sections & Tools' });
    fireEvent.click(within(reopened).getByRole('button', { name: /Sync History/i }));

    await screen.findByRole('dialog', { name: 'Firefly Sync History' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'More Sections & Tools' })).toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close sync history' }));
    await waitFor(() => expect(document.activeElement === altroBtn).toBe(true));
  });

  it.each(['Altro', 'Sync History'])('discards the open %s overlay when moving to desktop', async (menu) => {
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });
    const mobile = spyOn(viewport, 'useIsMobileShell').mockReturnValue(true);
    restoreViewport = () => mobile.mockRestore();
    const shell = () => <AppShell activeTab="catalog" onTabChange={() => {}} />;
    const { rerender } = render(shell());
    fireEvent.click(await screen.findByRole('button', { name: 'Altro' }));
    if (menu === 'Sync History') {
      fireEvent.click(await screen.findByRole('button', { name: /Sync History/ }));
    }
    await screen.findByRole('dialog', { name: menu === 'Altro' ? 'More Sections & Tools' : 'Firefly Sync History' });
    mobile.mockReturnValue(false);
    rerender(shell());
    await screen.findByRole('complementary', { name: 'Sidebar' });
    mobile.mockReturnValue(true);
    rerender(shell());
    expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Altro' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('hides bottom navigation when virtual keyboard shrinks visualViewport, but stays visible on pinch-zoom', async () => {
    restoreViewport = mockViewport({
      width: 440,
      height: 956,
      coarsePointer: true,
      visualViewportHeight: 956,
      visualViewportScale: 1,
    });
    mockShellFetch({
      env: {
        app_env: 'prod',
        firefly_writes_enabled: true,
        firefly_writes_expires_at: null,
        auto_relock_minutes: 15,
      },
    });

    render(<AppShell activeTab="al-volo" onTabChange={() => {}} />);
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();

    // Keyboard opens (unscaled height drops below 80%)
    act(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 520 });
      Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: 1 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => {
      expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
    });

    // Pinch-zoom (height halved but scale=2 => effective height still 100%)
    act(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 478 });
      Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: 2 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    });
  });
});

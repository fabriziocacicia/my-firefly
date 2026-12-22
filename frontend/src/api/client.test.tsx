import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import {
  api,
  fetchAttachmentBlob,
  isSessionExpired,
  resetSessionExpiredForTests,
  SessionExpiredError,
} from './client';
import { render, screen, fireEvent } from '@testing-library/react';
import { useFireflySyncJobs } from '../hooks/useFireflySyncJobs';

afterEach(() => {
  mock.restore();
  resetSessionExpiredForTests();
});

describe('api client Authelia 401 guard and GET timeout', () => {
  it('sends Accept: application/json on JSON requests and FormData uploads', async () => {
    const captured: Array<{ headers: Record<string, string>; signal: AbortSignal | null | undefined; method: string }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      captured.push({
        headers: (init?.headers as Record<string, string>) ?? {},
        signal: init?.signal,
        method: init?.method ?? 'GET',
      });
      return Response.json({});
    });

    await api.environment.getStatus();
    const file = new File(['abc'], 'receipt.jpg', { type: 'image/jpeg' });
    await api.receipts.uploadAttachment(1, file);

    expect(captured[0].headers['Accept']).toBe('application/json');
    expect(captured[0].headers['Content-Type']).toBe('application/json');
    expect(captured[0].signal).toBeTruthy();

    expect(captured[1].headers['Accept']).toBe('application/json');
    expect(captured[1].headers['Content-Type']).toBeUndefined();
    expect(captured[1].signal).toBeUndefined();
  });

  it('throws SessionExpiredError on 401 text/html before parsing JSON and marks session expired', async () => {
    spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><body>Authelia Login</body></html>', {
        status: 401,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    let thrown: unknown = null;
    try {
      await api.products.list();
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(SessionExpiredError);
    expect(isSessionExpired()).toBe(true);
  });

  it('preserves JSON 403 errors (DEV FIREFLY_READ_ONLY) without triggering session expiry', async () => {
    spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json(
        { detail: 'Firefly writes disabled in DEV', code: 'FIREFLY_READ_ONLY' },
        { status: 403 }
      )
    );

    let thrown: unknown = null;
    try {
      await api.receipts.pushToFirefly(1);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(SessionExpiredError);
    expect((thrown as Error).message).toBe('Firefly writes disabled in DEV');
    expect(isSessionExpired()).toBe(false);
  });

  it('honors caller cancellation and the read deadline independently without timing out writes', async () => {
    const deadline = new AbortController();
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const signals: Array<AbortSignal | null | undefined> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      signals.push(init?.signal);
      return Response.json({});
    });

    const controller = new AbortController();
    await api.products.list({}, { signal: controller.signal });
    const other = new AbortController();
    await api.products.list({}, { signal: other.signal });
    await api.fireflySync.syncTransactions('full');

    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(signals[0]?.aborted).toBe(false);
    controller.abort();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    deadline.abort();
    expect(signals[1]?.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    expect(signals[2]).toBeUndefined();
  });

  it('fetchAttachmentBlob uses redirect: manual and triggers SessionExpiredError on opaqueredirect or 401', async () => {
    const seenRedirects: Array<RequestRedirect | undefined> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      seenRedirects.push(init?.redirect);
      return {
        type: 'opaqueredirect',
        status: 0,
        ok: false,
      } as unknown as Response;
    });

    let thrown: unknown = null;
    try {
      await fetchAttachmentBlob(1, 2);
    } catch (err) {
      thrown = err;
    }

    expect(seenRedirects[0]).toBe('manual');
    expect(thrown).toBeInstanceOf(SessionExpiredError);
    expect(isSessionExpired()).toBe(true);
  });

  it('useFireflySyncJobs closes EventSource on onerror with readyState === 2 and triggers 401 check via refreshJobs', async () => {
    let closed = false;
    let instance: { readyState: number; onerror: (() => void) | null; close: () => void } | null = null;
    const origES = globalThis.EventSource;

    class FakeEventSource {
      static CLOSED = 2;
      readyState = 1;
      onerror: (() => void) | null = null;
      constructor() {
        instance = this;
      }
      addEventListener() {}
      close() {
        closed = true;
        this.readyState = 2;
      }
    }

    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    let listCall = 0;
    spyOn(globalThis, 'fetch').mockImplementation(async () => {
      listCall += 1;
      if (listCall === 1) {
        return Response.json([
          {
            id: 1,
            product_id: 1,
            status: 'running',
            total_splits: 1,
            processed_splits: 0,
            failed_splits: 0,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      return new Response('<html>Login</html>', { status: 401 });
    });
    spyOn(console, 'error').mockImplementation(() => {});

    try {
      function Probe() {
        const { hasActiveJobs } = useFireflySyncJobs();
        return <span>{hasActiveJobs ? 'active' : 'idle'}</span>;
      }

      render(<Probe />);
      await screen.findByText('active');
      expect(instance).not.toBeNull();
      instance!.readyState = 2;
      instance!.onerror?.();

      // Let refreshJobs resolve the 401 response
      await new Promise((r) => setTimeout(r, 20));
      expect(closed).toBe(true);
      expect(isSessionExpired()).toBe(true);
    } finally {
      globalThis.EventSource = origES;
      fireEvent.click(document.body);
    }
  });
});

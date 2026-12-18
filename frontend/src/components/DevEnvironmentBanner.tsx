import React, { useEffect, useRef, useState } from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { api } from '../api/client';
import { EnvironmentStatus } from '../types';

export function computeRemainingSeconds(expiresAtIso: string | null, nowMs: number = Date.now()): number {
  if (!expiresAtIso) {
    return 0;
  }
  const expiresMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expiresMs)) {
    return 0;
  }
  return Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
}

export function formatCountdown(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export const DevEnvironmentBanner: React.FC = () => {
  const [status, setStatus] = useState<EnvironmentStatus | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const refreshInFlightRef = useRef(false);

  useEffect(() => {
    let active = true;
    api.environment
      .getStatus()
      .then((res) => {
        if (!active) return;
        setStatus(res);
        setRemainingSeconds(
          res.firefly_writes_enabled ? computeRemainingSeconds(res.firefly_writes_expires_at) : 0
        );
      })
      .catch(() => {
        // Initial status check failure keeps default UI unobtrusive.
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (status?.app_env !== 'dev') {
      return;
    }
    const previousTitle = document.title;
    if (!previousTitle.startsWith('[DEV] ')) {
      document.title = `[DEV] ${previousTitle}`;
    }
    return () => {
      document.title = previousTitle;
    };
  }, [status?.app_env]);

  useEffect(() => {
    if (
      status?.app_env !== 'dev' ||
      !status.firefly_writes_enabled ||
      !status.firefly_writes_expires_at
    ) {
      setRemainingSeconds(0);
      refreshInFlightRef.current = false;
      return;
    }

    const expiresAtIso = status.firefly_writes_expires_at;
    let cancelled = false;

    const syncTimer = () => {
      const nextRemaining = computeRemainingSeconds(expiresAtIso);
      setRemainingSeconds(nextRemaining);
      if (nextRemaining <= 0 && !refreshInFlightRef.current) {
        refreshInFlightRef.current = true;
        api.environment
          .getStatus()
          .then((fresh) => {
            if (!cancelled) {
              setStatus(fresh);
            }
          })
          .catch(() => {
            // Retry on next interval tick if transient.
          })
          .finally(() => {
            refreshInFlightRef.current = false;
          });
      }
    };

    refreshInFlightRef.current = false;
    syncTimer();
    const intervalId = window.setInterval(syncTimer, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [status?.app_env, status?.firefly_writes_enabled, status?.firefly_writes_expires_at]);

  if (status?.app_env !== 'dev') {
    return null;
  }

  const writesEnabled = status.firefly_writes_enabled;

  const handleToggle = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const updated = await api.environment.setFireflyWrites(!writesEnabled);
      setStatus(updated);
      setRemainingSeconds(
        updated.firefly_writes_enabled
          ? computeRemainingSeconds(updated.firefly_writes_expires_at)
          : 0
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update Firefly write mode';
      setError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="region"
      aria-label="Development environment status"
      className={
        writesEnabled
          ? 'bg-rose-600 text-white border-b border-rose-700'
          : 'bg-amber-400 text-amber-950 border-b border-amber-500'
      }
    >
      <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={
              writesEnabled
                ? 'inline-flex items-center px-2 py-0.5 rounded font-bold tracking-wide bg-white text-rose-700'
                : 'inline-flex items-center px-2 py-0.5 rounded font-bold tracking-wide bg-amber-950 text-amber-100'
            }
          >
            DEV
          </span>
          <span className="inline-flex items-center gap-1.5 font-semibold">
            {writesEnabled ? (
              <>
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Firefly: WRITES ENABLED</span>
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Firefly: Read-Only</span>
              </>
            )}
          </span>
          {writesEnabled && (
            <span
              data-testid="dev-writes-countdown"
              className="font-mono tabular-nums font-semibold px-1.5 py-0.5 rounded bg-rose-800/70 text-white"
            >
              {formatCountdown(remainingSeconds)}
            </span>
          )}
          {error && (
            <span
              role="alert"
              className={
                writesEnabled
                  ? 'px-2 py-0.5 rounded bg-rose-950/70 text-rose-100 font-medium'
                  : 'px-2 py-0.5 rounded bg-rose-700 text-white font-medium'
              }
            >
              {error}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={handleToggle}
          disabled={isSubmitting}
          className={
            writesEnabled
              ? 'px-2.5 py-1 rounded-md font-semibold bg-white text-rose-700 hover:bg-rose-50 disabled:opacity-60 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-white focus-visible:ring-offset-rose-600'
              : 'px-2.5 py-1 rounded-md font-semibold bg-amber-950 text-amber-50 hover:bg-amber-900 disabled:opacity-60 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-amber-950 focus-visible:ring-offset-amber-400'
          }
        >
          {writesEnabled ? 'Lock Now' : `Enable Writes (${status.auto_relock_minutes}m)`}
        </button>
      </div>
    </div>
  );
};

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { DevEnvironmentContext } from '../context/DevEnvironmentContext';
import type { EnvironmentStatus } from '../types';

export function computeRemainingSeconds(
  expiresAtIso: string | null,
  nowMs: number = Date.now()
): number {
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

export interface UseDevEnvironmentResult {
  status: EnvironmentStatus | null;
  isDev: boolean;
  writesEnabled: boolean;
  autoRelockMinutes: number;
  remainingSeconds: number;
  isSubmitting: boolean;
  error: string | null;
  clearError: () => void;
  toggleWrites: () => Promise<void>;
}

export function useDevEnvironmentState(enabled: boolean = true): UseDevEnvironmentResult {
  const [status, setStatus] = useState<EnvironmentStatus | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }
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
  }, [enabled]);

  const isDev = status?.app_env === 'dev';
  const writesEnabled = isDev && Boolean(status?.firefly_writes_enabled);
  const autoRelockMinutes = status?.auto_relock_minutes ?? 15;

  useEffect(() => {
    if (!isDev) {
      return;
    }
    const previousTitle = document.title;
    if (!previousTitle.startsWith('[DEV] ')) {
      document.title = `[DEV] ${previousTitle}`;
    }
    return () => {
      document.title = previousTitle;
    };
  }, [isDev]);

  useEffect(() => {
    if (!isDev || !status?.firefly_writes_enabled || !status.firefly_writes_expires_at) {
      setRemainingSeconds(0);
      return;
    }

    const expiresAtIso = status.firefly_writes_expires_at;
    let cancelled = false;
    let refreshInFlight = false;

    const syncTimer = () => {
      const nextRemaining = computeRemainingSeconds(expiresAtIso);
      setRemainingSeconds(nextRemaining);
      if (nextRemaining <= 0 && !refreshInFlight) {
        refreshInFlight = true;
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
            refreshInFlight = false;
          });
      }
    };

    syncTimer();
    const intervalId = window.setInterval(syncTimer, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [isDev, status?.firefly_writes_enabled, status?.firefly_writes_expires_at]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const toggleWrites = useCallback(async () => {
    if (!isDev || submittingRef.current) {
      return;
    }
    submittingRef.current = true;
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
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [isDev, writesEnabled]);

  return {
    status,
    isDev,
    writesEnabled,
    autoRelockMinutes,
    remainingSeconds,
    isSubmitting,
    error,
    clearError,
    toggleWrites,
  };
}

export function useDevEnvironment(): UseDevEnvironmentResult {
  const context = useContext(DevEnvironmentContext);
  const local = useDevEnvironmentState(context === null);
  return context ?? local;
}

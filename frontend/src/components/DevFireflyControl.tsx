import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, Lock, ShieldAlert } from 'lucide-react';
import { formatCountdown } from '../hooks/useDevEnvironment';

export interface FireflyConnectionStatus {
  connected: boolean;
  version?: string;
}

export interface DevFireflyControlProps {
  fireflyStatus: FireflyConnectionStatus | null;
  writesEnabled: boolean;
  autoRelockMinutes: number;
  remainingSeconds: number;
  isSubmitting: boolean;
  error: string | null;
  onClearError: () => void;
  onToggleWrites: () => Promise<void>;
}

export const DevFireflyControl: React.FC<DevFireflyControlProps> = ({
  fireflyStatus,
  writesEnabled,
  autoRelockMinutes,
  remainingSeconds,
  isSubmitting,
  error,
  onClearError,
  onToggleWrites,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        onClearError();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsOpen(false);
        onClearError();
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClearError]);

  const formattedCountdown = formatCountdown(remainingSeconds);
  const connectionLabel = fireflyStatus
    ? fireflyStatus.connected
      ? `Firefly ${fireflyStatus.version || 'Connected'}`
      : 'Firefly Offline'
    : 'Checking Firefly connection…';

  const triggerAriaLabel = writesEnabled
    ? `DEV Writes enabled (${formattedCountdown}), ${connectionLabel}`
    : `DEV Read-Only, ${connectionLabel}`;

  const dotClass = writesEnabled
    ? fireflyStatus
      ? fireflyStatus.connected
        ? 'bg-emerald-300 ring-1 ring-white/60'
        : 'bg-rose-200 ring-1 ring-white/60'
      : 'bg-rose-200/70 ring-1 ring-white/60'
    : fireflyStatus
      ? fireflyStatus.connected
        ? 'bg-emerald-500'
        : 'bg-rose-500'
      : 'bg-slate-300';

  const handleTriggerClick = () => {
    setIsOpen((prev) => {
      if (prev) {
        onClearError();
      }
      return !prev;
    });
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={popoverId}
        aria-label={triggerAriaLabel}
        onClick={handleTriggerClick}
        className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-full border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
          writesEnabled
            ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700 focus-visible:ring-rose-500'
            : 'bg-amber-50 text-amber-900 border-amber-300/90 hover:bg-amber-100/80 focus-visible:ring-amber-500'
        }`}
      >
        <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
        {writesEnabled ? (
          <>
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Writes</span>
            <span
              data-testid="dev-writes-countdown"
              className="font-mono tabular-nums font-semibold px-1 py-0.5 rounded bg-rose-800/70 text-white leading-none"
            >
              {formattedCountdown}
            </span>
          </>
        ) : (
          <>
            <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden sm:inline">Read-Only</span>
          </>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {isOpen && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Development Firefly controls"
          className="absolute right-0 mt-2 w-72 sm:w-80 rounded-xl bg-white border border-slate-200 shadow-lg shadow-slate-900/10 p-3.5 z-50 text-left space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-900 tracking-tight">DEV Environment</span>
            <span
              className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                writesEnabled
                  ? 'bg-rose-100 text-rose-800'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {writesEnabled ? 'Writes Enabled' : 'Read-Only'}
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-700">
            {fireflyStatus ? (
              fireflyStatus.connected ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" aria-hidden="true" />
              )
            ) : (
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300 shrink-0" aria-hidden="true" />
            )}
            <span className="font-medium">{connectionLabel}</span>
          </div>

          <div
            className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
              writesEnabled
                ? 'bg-rose-50 border-rose-200 text-rose-950'
                : 'bg-amber-50/80 border-amber-200/80 text-amber-950'
            }`}
          >
            {writesEnabled ? (
              <>
                Writes to live Firefly III are unlocked. Auto-locks in{' '}
                <span className="font-mono tabular-nums font-bold">{formattedCountdown}</span>.
              </>
            ) : (
              'Mutating Firefly III calls (POST, PUT, PATCH, DELETE) are blocked locally with dry-run logs.'
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-medium text-rose-800"
            >
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={onToggleWrites}
            disabled={isSubmitting}
            className={`w-full px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
              writesEnabled
                ? 'bg-rose-600 text-white hover:bg-rose-700 focus-visible:ring-rose-500'
                : 'bg-amber-900 text-amber-50 hover:bg-amber-950 focus-visible:ring-amber-600'
            }`}
          >
            {writesEnabled ? 'Lock Now' : `Enable Writes (${autoRelockMinutes}m)`}
          </button>
        </div>
      )}
    </div>
  );
};

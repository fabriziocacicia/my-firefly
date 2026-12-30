import React, { useId, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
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
  compact?: boolean;
  side?: 'bottom' | 'top' | 'right' | 'left';
  align?: 'start' | 'center' | 'end';
}

function renderConnectionIndicator(
  fireflyStatus: FireflyConnectionStatus | null,
  writesEnabled: boolean
): React.ReactNode {
  if (fireflyStatus && !fireflyStatus.connected) {
    return (
      <AlertCircle
        className={`w-3.5 h-3.5 shrink-0 ${writesEnabled ? 'text-white' : 'text-rose-700'}`}
        aria-hidden="true"
      />
    );
  }
  if (fireflyStatus?.connected) {
    return (
      <span
        className={`w-2 h-2 rounded-full shrink-0 ${
          writesEnabled ? 'bg-emerald-300 ring-1 ring-white/70' : 'bg-emerald-600'
        }`}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className={`w-2 h-2 rounded-full shrink-0 ${
        writesEnabled ? 'bg-rose-200/80 ring-1 ring-white/60' : 'bg-slate-500'
      }`}
      aria-hidden="true"
    />
  );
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
  compact = false,
  side = 'bottom',
  align = 'end',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [liveState, setLiveState] = useState({ prevWrites: writesEnabled, text: '' });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  if (liveState.prevWrites !== writesEnabled) {
    setLiveState({
      prevWrites: writesEnabled,
      text: writesEnabled
        ? `Firefly writes enabled. Auto-locks in ${autoRelockMinutes} minutes.`
        : 'Firefly writes locked. Read-only mode active.',
    });
  }
  const liveAnnouncement = liveState.text;

  const formattedCountdown = formatCountdown(remainingSeconds);
  const connectionLabel = fireflyStatus
    ? fireflyStatus.connected
      ? `Firefly ${fireflyStatus.version || 'Connected'}`
      : 'Firefly Offline'
    : 'Checking Firefly connection…';

  const triggerAriaLabel = writesEnabled
    ? `Writes enabled, DEV, ${connectionLabel}`
    : `Read-Only, DEV, ${connectionLabel}`;

  const handleOpenChange = (nextOpen: boolean, details: Popover.Root.ChangeEventDetails) => {
    if (!nextOpen && isSubmitting) {
      details.cancel();
      return;
    }
    setIsOpen(nextOpen);
    if (!nextOpen) {
      onClearError();
    }
  };

  const handleToggleClick = () => {
    if (!isSubmitting) {
      void onToggleWrites();
    }
  };

  // Powered by Base UI Popover positioning, focus management, and dismissal
  // Source: https://base-ui.com/react/components/popover
  return (
    <div className={compact ? 'relative flex justify-center' : 'relative'}>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </div>

      <Popover.Root open={isOpen} onOpenChange={handleOpenChange}>
        <Popover.Trigger
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-label={triggerAriaLabel}
          className={`flex items-center justify-center mobile-shell:min-h-11 rounded-full border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
            compact
              ? 'w-10 h-10 p-0 gap-0'
              : 'gap-1.5 px-2.5 py-1.5 w-full'
          } ${
            writesEnabled
              ? 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700 focus-visible:ring-rose-600'
              : 'bg-amber-50 text-amber-900 border-amber-600 hover:bg-amber-100/80 focus-visible:ring-amber-700'
          }`}
        >
          {compact ? (
            <>
              {writesEnabled ? (
                <>
                  <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span data-testid="dev-writes-countdown" className="sr-only">
                    {formattedCountdown}
                  </span>
                </>
              ) : (
                <span className="relative flex items-center justify-center">
                  <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="absolute -top-1 -right-1.5">
                    {renderConnectionIndicator(fireflyStatus, writesEnabled)}
                  </span>
                </span>
              )}
            </>
          ) : (
            <>
              {renderConnectionIndicator(fireflyStatus, writesEnabled)}
              {writesEnabled ? (
                <>
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Writes</span>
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
                  <span>Read-Only</span>
                </>
              )}
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 ml-auto transition-transform motion-reduce:transition-none ${isOpen ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </>
          )}
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Positioner
            side={side}
            align={align}
            sideOffset={8}
            collisionPadding={12}
            className="z-[60]"
          >
            <Popover.Popup
              ref={dialogRef}
              id={popoverId}
              role="dialog"
              aria-label="Development Firefly controls"
              tabIndex={-1}
              initialFocus={dialogRef}
              finalFocus={triggerRef}
              className="w-72 sm:w-80 max-w-[calc(100vw-1.5rem)] rounded-xl bg-white border border-slate-200 shadow-lg shadow-slate-900/10 p-3.5 text-left space-y-3 focus:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900 tracking-tight">DEV Environment</span>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    writesEnabled ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-900'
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
                  <span className="w-2.5 h-2.5 rounded-full bg-slate-500 shrink-0" aria-hidden="true" />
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
                onClick={handleToggleClick}
                aria-disabled={isSubmitting}
                aria-busy={isSubmitting}
                className={`w-full mobile-shell:min-h-11 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer aria-disabled:opacity-60 aria-disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 ${
                  writesEnabled
                    ? 'bg-rose-600 text-white hover:bg-rose-700 focus-visible:ring-rose-600'
                    : 'bg-amber-900 text-amber-50 hover:bg-amber-950 focus-visible:ring-amber-700'
                }`}
              >
                {writesEnabled ? 'Lock Now' : `Enable Writes (${autoRelockMinutes}m)`}
              </button>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
};

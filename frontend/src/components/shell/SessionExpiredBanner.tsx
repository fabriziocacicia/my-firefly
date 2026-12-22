import React, { useSyncExternalStore } from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';
import { isSessionExpired, subscribeSessionExpired } from '../../api/client';

export interface SessionExpiredBannerProps {
  onReload?: () => void;
}

export const SessionExpiredBanner: React.FC<SessionExpiredBannerProps> = ({
  onReload = () => window.location.reload(),
}) => {
  const expired = useSyncExternalStore(
    subscribeSessionExpired,
    isSessionExpired,
    () => false
  );

  if (!expired) {
    return null;
  }

  return (
    <div
      role="alert"
      className="sticky top-0 z-[70] bg-rose-50 border-b border-rose-200 px-4 py-3 text-rose-900 shadow-xs"
    >
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start sm:items-center gap-2.5 text-xs sm:text-sm">
          <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
          <span>
            <strong>Your session has expired</strong> — sign in again to continue. Local receipt drafts and attachments are preserved.
          </span>
        </div>
        <button
          type="button"
          onClick={onReload}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 focus-visible:ring-offset-1"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Sign in again
        </button>
      </div>
    </div>
  );
};

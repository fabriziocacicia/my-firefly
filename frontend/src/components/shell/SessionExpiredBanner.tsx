import React, { useSyncExternalStore } from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';
import { isSessionExpired, subscribeSessionExpired } from '../../api/client';
import { useReceiptWorkbench } from '../../context/ReceiptWorkbenchContext';

export interface SessionExpiredBannerProps {
  onReload?: () => void;
}

export const SessionExpiredBanner: React.FC<SessionExpiredBannerProps> = ({
  onReload = () => window.location.reload(),
}) => {
  const { attachmentStatus, submitting, draftIssue, persistDraft } = useReceiptWorkbench();
  const expired = useSyncExternalStore(
    subscribeSessionExpired,
    isSessionExpired,
    () => false
  );

  if (!expired) {
    return null;
  }

  const busy = submitting || attachmentStatus === 'saving';
  const handleSignIn = () => {
    const issue = persistDraft();
    if (issue === 'storage') return;
    if (issue === 'conflict' &&
        !window.confirm('Another tab changed the saved receipt. Reload that version and discard changes in this tab?')) {
      return;
    }
    if (attachmentStatus === 'write-error' &&
        !window.confirm('The receipt attachment change could not be saved. Sign in anyway and lose that change?')) {
      return;
    }
    onReload();
  };

  let message = 'Local receipt drafts and attachments are preserved.';
  if (draftIssue === 'conflict') message = 'Another tab changed the saved receipt. Sign in to reload that version.';
  else if (draftIssue === 'storage') message = 'Could not save your receipt draft. Check device storage and try again.';
  else if (attachmentStatus === 'write-error') message = 'The attachment change could not be saved on this device.';

  return (
    <div
      role="alert"
      className="sticky top-0 z-[70] bg-rose-50 border-b border-rose-200 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 text-rose-900 shadow-xs"
    >
      <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start sm:items-center gap-2.5 text-xs sm:text-sm">
          <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
          <span>
            <strong>Your session has expired</strong> — sign in again to continue. {message}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleSignIn}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 focus-visible:ring-offset-1"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          Sign in again
        </button>
      </div>
    </div>
  );
};

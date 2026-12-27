import React, { useState } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface DraftConflictDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirmReload: () => Promise<boolean>;
}

export const DraftConflictDialog: React.FC<DraftConflictDialogProps> = ({
  open,
  onOpenChange,
  onConfirmReload,
}) => {
  const [reloading, setReloading] = useState(false);
  const [reloadError, setReloadError] = useState<string | null>(null);

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails: AlertDialog.Root.ChangeEventDetails
  ) => {
    if (
      !nextOpen &&
      reloading &&
      (eventDetails.reason === 'escape-key' || eventDetails.reason === 'outside-press')
    ) {
      eventDetails.cancel();
      return;
    }
    if (!nextOpen) {
      setReloadError(null);
    }
    onOpenChange(nextOpen);
  };

  const handleConfirm = async () => {
    setReloading(true);
    setReloadError(null);
    try {
      const reloaded = await onConfirmReload();
      if (reloaded) {
        onOpenChange(false);
      } else {
        setReloadError(
          'Could not reload the saved draft or attachment from browser storage. Your current edits remain open.'
        );
      }
    } catch (err) {
      console.error('Failed to reload saved draft:', err);
      setReloadError(
        'Could not reload the saved draft or attachment from browser storage. Your current edits remain open.'
      );
    } finally {
      setReloading(false);
    }
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={handleOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-[80] bg-slate-900/50 backdrop-blur-[1px]" />
        <AlertDialog.Viewport className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <AlertDialog.Popup className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-4 focus:outline-none">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-rose-50 border border-rose-200 shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-600" aria-hidden="true" />
              </div>
              <div className="space-y-1.5 min-w-0">
                <AlertDialog.Title className="text-base font-bold text-slate-900">
                  Discard edits and reload saved copy?
                </AlertDialog.Title>
                <AlertDialog.Description className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  Another tab changed the saved receipt draft or attachment. Reloading replaces the
                  unsaved edits in this tab with the latest version stored in this browser.
                  Cancelling keeps your current edits visible.
                </AlertDialog.Description>
              </div>
            </div>

            {reloadError && (
              <p
                role="alert"
                className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800"
              >
                {reloadError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <AlertDialog.Close
                disabled={reloading}
                className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
              >
                Cancel
              </AlertDialog.Close>
              <button
                type="button"
                disabled={reloading}
                onClick={handleConfirm}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-1"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} aria-hidden="true" />
                {reloading ? 'Reloading...' : 'Discard & Reload'}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
};

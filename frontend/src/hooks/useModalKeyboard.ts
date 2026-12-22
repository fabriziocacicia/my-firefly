import React, { useEffect } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface UseModalKeyboardOptions {
  dialogRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  isOpen?: boolean;
  disabled?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      el === document.activeElement ||
      (typeof el.checkVisibility === 'function'
        ? el.checkVisibility()
        : el.getClientRects().length > 0)
  );
}

/**
 * Shared keyboard UX for modal dialogs: Escape closes the dialog (unless an inner
 * control such as an open dropdown already handled it by calling `preventDefault()`,
 * or `disabled` is set while busy), Tab/Shift+Tab cycle within the dialog, focus
 * moves into the dialog on open and returns to the previously focused element (or
 * `returnFocusRef`) on close.
 * Prefer `initialFocusRef` over `autoFocus`: React applies `autoFocus` before this
 * hook can record the element to return focus to.
 */
export function useModalKeyboard({
  dialogRef,
  onClose,
  isOpen = true,
  disabled = false,
  initialFocusRef,
  returnFocusRef,
}: UseModalKeyboardOptions): void {
  useEffect(() => {
    if (!isOpen) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const focusAlreadyInside = Boolean(dialog?.contains(document.activeElement));
    const initialTarget =
      initialFocusRef?.current ?? (dialog ? getFocusableElements(dialog)[0] : undefined);
    if (!focusAlreadyInside) {
      initialTarget?.focus();
    }
    return () => {
      const returnTarget = returnFocusRef?.current ?? previousFocus;
      if (returnTarget?.isConnected) {
        returnTarget.focus();
      }
    };
    // Focus must only move when the dialog opens or closes; refs are stable.
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (!disabled) onClose();
        return;
      }
      const dialog = dialogRef.current;
      if (e.key !== 'Tab' || !dialog) return;
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (!dialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, disabled, onClose, dialogRef]);
}

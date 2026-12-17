import React, { useRef } from 'react';

export interface UseModalBackdropCloseOptions {
  onClose: () => void;
  disabled?: boolean;
}

export interface ModalBackdropHandlers {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  onClick: (e: React.MouseEvent<HTMLElement>) => void;
}

/**
 * Only dismiss a modal when both the pointer-down and pointer-up happen on the
 * backdrop itself, preventing accidental closes when dragging/selecting text out
 * of inputs or lists onto the overlay.
 */
export function useModalBackdropClose({
  onClose,
  disabled = false,
}: UseModalBackdropCloseOptions): ModalBackdropHandlers {
  const backdropPressedRef = useRef(false);

  return {
    onPointerDown: (e) => {
      backdropPressedRef.current = !disabled && e.target === e.currentTarget;
    },
    onPointerUp: (e) => {
      if (!backdropPressedRef.current) return;
      if (disabled) {
        backdropPressedRef.current = false;
        return;
      }
      const releaseTarget =
        (e.pointerType === 'touch' || e.pointerType === 'pen') &&
        typeof document !== 'undefined' &&
        typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(e.clientX, e.clientY)
          : e.target;
      backdropPressedRef.current = releaseTarget === e.currentTarget;
    },
    onPointerCancel: () => {
      backdropPressedRef.current = false;
    },
    onClick: (e) => {
      const shouldClose =
        !disabled && backdropPressedRef.current && e.target === e.currentTarget;
      backdropPressedRef.current = false;
      if (shouldClose) {
        onClose();
      }
    },
  };
}

import React from 'react';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useModalBackdropClose } from './useModalBackdropClose';

afterEach(() => {
  cleanup();
});

const Harness: React.FC<{ onClose: () => void; disabled?: boolean }> = ({
  onClose,
  disabled = false,
}) => {
  const backdropHandlers = useModalBackdropClose({ onClose, disabled });
  return (
    <div role="dialog" aria-modal="true" {...backdropHandlers}>
      <div>
        <input aria-label="Inner input" />
      </div>
    </div>
  );
};

describe('useModalBackdropClose', () => {
  it('only closes for clicks that start and end on the backdrop', () => {
    const onClose = mock(() => {});
    render(<Harness onClose={onClose} />);

    const backdrop = screen.getByRole('dialog');
    const input = screen.getByLabelText('Inner input');

    // Drag starts inside modal and releases on backdrop -> do NOT close
    fireEvent.pointerDown(input);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();

    // Press starts on backdrop and releases inside modal -> do NOT close
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(input);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();

    // Genuine click on backdrop -> closes once
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('respects pointerCancel and disabled flag', () => {
    const onClose = mock(() => {});
    const { rerender } = render(<Harness onClose={onClose} />);

    const backdrop = screen.getByRole('dialog');

    fireEvent.pointerDown(backdrop);
    fireEvent.pointerCancel(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();

    rerender(<Harness onClose={onClose} disabled={true} />);
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('uses elementFromPoint for touch/pen release detection when backdrop captures pointer', () => {
    const onClose = mock(() => {});
    render(<Harness onClose={onClose} />);

    const backdrop = screen.getByRole('dialog');
    const input = screen.getByLabelText('Inner input');
    const elementFromPoint = spyOn(document, 'elementFromPoint');

    try {
      elementFromPoint.mockReturnValueOnce(input).mockReturnValueOnce(backdrop);

      fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
      fireEvent.pointerUp(backdrop, { pointerType: 'touch', clientX: 120, clientY: 120 });
      fireEvent.click(backdrop);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
      fireEvent.pointerUp(backdrop, { pointerType: 'touch', clientX: 5, clientY: 5 });
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      elementFromPoint.mockRestore();
    }
  });
});

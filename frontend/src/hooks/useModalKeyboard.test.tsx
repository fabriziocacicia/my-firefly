import React, { useRef } from 'react';
import { afterEach, describe, expect, it, mock } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useModalKeyboard } from './useModalKeyboard';

afterEach(() => {
  cleanup();
});

interface HarnessProps {
  onClose: () => void;
  isOpen?: boolean;
  disabled?: boolean;
  useInitialFocus?: boolean;
  useReturnFocus?: boolean;
}

const Harness: React.FC<HarnessProps> = ({
  onClose,
  isOpen = true,
  disabled = false,
  useInitialFocus = false,
  useReturnFocus = false,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLButtonElement>(null);
  useModalKeyboard({
    isOpen,
    dialogRef,
    onClose,
    disabled,
    initialFocusRef: useInitialFocus ? initialFocusRef : undefined,
    returnFocusRef: useReturnFocus ? returnFocusRef : undefined,
  });
  return (
    <div>
      <button type="button">Page button</button>
      <button type="button" ref={returnFocusRef}>
        Trigger
      </button>
      {isOpen && (
        <div role="dialog" ref={dialogRef}>
          <button type="button">First</button>
          <input
            aria-label="Inner input"
            ref={initialFocusRef}
            onKeyDown={(e) => {
              if (e.key === 'Escape') e.preventDefault();
            }}
          />
          <button type="button">Last</button>
          <div style={{ display: 'none' }}>
            <button type="button">Hidden</button>
          </div>
        </div>
      )}
    </div>
  );
};

describe('useModalKeyboard', () => {
  it('moves focus into the dialog on open and restores the previous focus on close', () => {
    const onClose = mock(() => {});
    const { rerender } = render(<Harness onClose={onClose} isOpen={false} />);
    const pageButton = screen.getByRole('button', { name: 'Page button' });
    pageButton.focus();

    rerender(<Harness onClose={onClose} isOpen />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));

    rerender(<Harness onClose={onClose} isOpen={false} />);
    expect(document.activeElement).toBe(pageButton);
  });

  it('honours initialFocusRef and returnFocusRef', () => {
    const onClose = mock(() => {});
    const { rerender } = render(
      <Harness onClose={onClose} isOpen={false} useInitialFocus useReturnFocus />
    );
    screen.getByRole('button', { name: 'Page button' }).focus();

    rerender(<Harness onClose={onClose} isOpen useInitialFocus useReturnFocus />);
    expect(document.activeElement).toBe(screen.getByLabelText('Inner input'));

    rerender(<Harness onClose={onClose} isOpen={false} useInitialFocus useReturnFocus />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Trigger' }));
  });

  it('closes on Escape unless disabled, closed, or already handled by an inner control', () => {
    const onClose = mock(() => {});
    const { rerender } = render(<Harness onClose={onClose} />);

    fireEvent.keyDown(screen.getByLabelText('Inner input'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<Harness onClose={onClose} disabled />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'First' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<Harness onClose={onClose} isOpen={false} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab and Shift+Tab focus cycling inside the visible dialog controls', () => {
    render(<Harness onClose={() => {}} />);
    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    const pageButton = screen.getByRole('button', { name: 'Page button' });
    pageButton.focus();
    fireEvent.keyDown(pageButton, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });
});

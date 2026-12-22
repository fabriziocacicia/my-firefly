import { useRef, useState } from 'react';
import { describe, expect, it, mock } from 'bun:test';
import { fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '@base-ui/react/dialog';
import { Drawer } from '@base-ui/react/drawer';
import { useVirtualizer } from '@tanstack/react-virtual';
import { PortalSelect } from './PortalSelect';
import { isMobileShellViewport } from '../../lib/viewport';
import { DEFAULT_VIRTUALIZER_INITIAL_RECT, mockViewport } from '../../test/testUtils';

describe('Base UI Dialog / Drawer + PortalSelect verification spike', () => {
  it('enforces backdrop dismiss invariants and busy lock on Base UI Dialog', () => {
    const onOpenChange = mock(() => {});

    const { rerender } = render(
      <Dialog.Root open onOpenChange={onOpenChange}>
        <Dialog.Portal>
          <Dialog.Backdrop data-testid="backdrop" />
          <Dialog.Popup data-testid="popup">
            <Dialog.Title>Test Dialog</Dialog.Title>
            <button type="button">Inside Action</button>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );

    const backdrop = screen.getByTestId('backdrop');
    const popup = screen.getByTestId('popup');

    // Drag starting on backdrop and releasing inside popup must not dismiss.
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(popup);
    fireEvent.click(popup);
    expect(onOpenChange).not.toHaveBeenCalled();

    // Pointer cancel must not dismiss.
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerCancel(backdrop);
    expect(onOpenChange).not.toHaveBeenCalled();

    // Full outside press on backdrop dismisses.
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onOpenChange).toHaveBeenCalledTimes(1);

    // Busy lock blocks both pointer dismissal and Escape key.
    onOpenChange.mockClear();
    rerender(
      <Dialog.Root
        open
        disablePointerDismissal
        onOpenChange={(nextOpen, eventDetails) => {
          if (!nextOpen && (eventDetails.reason === 'escape-key' || eventDetails.reason === 'outside-press')) {
            eventDetails.cancel();
            return;
          }
          onOpenChange(nextOpen);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop data-testid="backdrop" />
          <Dialog.Popup data-testid="popup">
            <Dialog.Title>Busy Dialog</Dialog.Title>
            <button type="button">Saving...</button>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    );

    fireEvent.pointerDown(screen.getByTestId('backdrop'));
    fireEvent.pointerUp(screen.getByTestId('backdrop'));
    fireEvent.click(screen.getByTestId('backdrop'));
    fireEvent.keyDown(screen.getByTestId('popup'), { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes nested PortalSelect on first Escape before closing parent Base UI Dialog and selects once', () => {
    const onChange = mock(() => {});

    function TestHarness() {
      const [open, setOpen] = useState(true);
      const [value, setValue] = useState('');
      return (
        <Dialog.Root open={open} onOpenChange={(next) => setOpen(next)}>
          <Dialog.Portal>
            <Dialog.Backdrop />
            <Dialog.Popup>
              <Dialog.Title>Nested Select Dialog</Dialog.Title>
              <PortalSelect
                ariaLabel="Choice"
                listboxLabel="Choice options"
                value={value}
                options={[
                  { value: 'a', label: 'Alpha' },
                  { value: 'b', label: 'Beta' },
                ]}
                onChange={(next) => {
                  onChange(next);
                  setValue(next);
                }}
              />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      );
    }

    render(<TestHarness />);

    const trigger = screen.getByRole('combobox', { name: 'Choice' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: 'Choice options' })).toBeTruthy();

    // First Escape closes only the listbox; dialog stays open.
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Choice options' }) === null).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Real pointer click sequence (mouseDown + click) selects exactly once without closing dialog.
    fireEvent.click(trigger);
    const beta = screen.getByRole('option', { name: 'Beta' });
    fireEvent.mouseDown(beta);
    fireEvent.click(beta);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Standalone click also works once.
    onChange.mockClear();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('option', { name: 'Alpha' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('a');

    // Escape when listbox is closed closes the dialog.
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('dialog') === null).toBe(true);
  });

  it('supports nested PortalSelect inside Base UI Drawer without losing Escape layering', () => {
    function DrawerHarness() {
      const [open, setOpen] = useState(true);
      const [value, setValue] = useState('a');
      return (
        <Drawer.Root open={open} onOpenChange={(next) => setOpen(next)}>
          <Drawer.Portal>
            <Drawer.Backdrop />
            <Drawer.Viewport>
              <Drawer.Popup>
                <Drawer.Content>
                  <Drawer.Title>Sheet</Drawer.Title>
                  <PortalSelect
                    ariaLabel="Unit"
                    listboxLabel="Unit options"
                    value={value}
                    options={[
                      { value: 'a', label: 'kg' },
                      { value: 'b', label: 'L' },
                    ]}
                    onChange={setValue}
                  />
                </Drawer.Content>
              </Drawer.Popup>
            </Drawer.Viewport>
          </Drawer.Portal>
        </Drawer.Root>
      );
    }

    render(<DrawerHarness />);
    const trigger = screen.getByRole('combobox', { name: 'Unit' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox', { name: 'Unit options' })).toBeTruthy();

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Unit options' }) === null).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('dialog') === null).toBe(true);
  });

  it('matches mobile-shell for portrait phones and coarse-pointer landscape iPhone 16 Pro Max', () => {
    let cleanup = mockViewport({ width: 440, height: 956, coarsePointer: true });
    expect(isMobileShellViewport()).toBe(true);
    cleanup();

    cleanup = mockViewport({ width: 956, height: 440, coarsePointer: true });
    expect(isMobileShellViewport()).toBe(true);
    cleanup();

    cleanup = mockViewport({ width: 768, height: 800, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    cleanup();

    cleanup = mockViewport({ width: 1440, height: 900, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    cleanup();
  });

  it('virtualizes a 300-item list with initialRect in zero-geometry happy-dom', () => {
    function VirtualList() {
      const scrollRef = useRef<HTMLDivElement>(null);
      const virtualizer = useVirtualizer({
        count: 300,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => 40,
        initialRect: DEFAULT_VIRTUALIZER_INITIAL_RECT,
        observeElementRect: (_instance, cb) => {
          cb({ width: DEFAULT_VIRTUALIZER_INITIAL_RECT.width, height: DEFAULT_VIRTUALIZER_INITIAL_RECT.height });
          return () => {};
        },
      });

      return (
        <div ref={scrollRef} style={{ height: 600, overflow: 'auto' }}>
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((item) => (
              <div key={item.key} data-testid="vitem">
                Tag #{item.index}
              </div>
            ))}
          </div>
        </div>
      );
    }

    render(<VirtualList />);
    const rendered = screen.getAllByTestId('vitem');
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(40);
  });
});

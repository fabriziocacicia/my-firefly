import { useRef, useState } from 'react';
import { describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Dialog } from '@base-ui/react/dialog';
import { Drawer } from '@base-ui/react/drawer';
import { useVirtualizer } from '@tanstack/react-virtual';
import { PortalSelect } from './PortalSelect';
import { DESKTOP_SHELL_MEDIA_QUERY, isMobileShellViewport } from '../../lib/viewport';
import { DEFAULT_VIRTUALIZER_INITIAL_RECT, mockViewport } from '../../test/testUtils';

describe('Base UI Dialog / Drawer + PortalSelect verification spike', () => {
  it('reveals the last option when ArrowUp opens the portal', async () => {
    const revealed: string[] = [];
    const scroll = spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
      revealed.push(this.id);
    });
    try {
      render(
        <PortalSelect
          ariaLabel="Unit" listboxLabel="Units" value=""
          options={[{ value: 'g', label: 'Grams' }, { value: 'kg', label: 'Kilograms' }]}
          onChange={mock(() => {})}
        />
      );
      const trigger = screen.getByRole('combobox', { name: 'Unit' });
      await act(async () => {
        fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      });
      const last = screen.getByRole('option', { name: 'Kilograms' });
      expect(trigger.getAttribute('aria-activedescendant')).toBe(last.id);
      expect(revealed).toContain(last.id);
    } finally {
      scroll.mockRestore();
    }
  });

  it('tracks the active portal option across disabled choices and clears it on selection', () => {
    const change = mock(() => {});
    render(
      <PortalSelect
        ariaLabel="Unit"
        listboxLabel="Units"
        value="kg"
        options={[
          { value: 'kg', label: 'Kilograms' },
          { value: 'g', label: 'Grams', disabled: true },
          { value: 'l', label: 'Litres' },
        ]}
        onChange={change}
      />
    );
    const trigger = screen.getByRole('combobox', { name: 'Unit' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const active = () => document.getElementById(trigger.getAttribute('aria-activedescendant') ?? '');
    expect(active()?.textContent).toBe('Kilograms');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(active()?.textContent).toBe('Litres');
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(change).toHaveBeenCalledWith('l');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('keeps spaces editable and clears the active reference when filtering a searchable list', async () => {
    render(
      <PortalSelect
        searchable clearable ariaLabel="Brand" listboxLabel="Brands" value="1"
        options={[{ value: '1', label: 'Brand One' }]} onChange={mock(() => {})}
      />
    );
    const trigger = screen.getByRole('combobox', { name: 'Brand' });
    await act(async () => {
      fireEvent.focus(trigger);
    });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const clear = screen.getByRole('option', { name: 'None (Clear)' });
    expect(trigger.getAttribute('aria-activedescendant')).toBe(clear.id);
    expect(fireEvent.keyDown(trigger, { key: ' ' })).toBe(true);
    fireEvent.change(trigger, { target: { value: 'Brand O' } });
    expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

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

  it.each([
    [440, 956, true, true],
    [956, 440, true, true],
    [956, 440, false, false],
    [768, 500, true, true],
    [768, 501, true, false],
    [768, 800, false, false],
    [1440, 900, false, false],
  ])('selects exactly one shell at %ix%i with coarse pointer %p', (width, height, coarsePointer, mobile) => {
    const restore = mockViewport({ width, height, coarsePointer });
    try {
      expect(isMobileShellViewport()).toBe(mobile);
      expect(window.matchMedia(DESKTOP_SHELL_MEDIA_QUERY).matches).toBe(!mobile);
    } finally {
      restore();
    }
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

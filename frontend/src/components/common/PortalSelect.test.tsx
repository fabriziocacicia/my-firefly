import { useState } from 'react';
import { describe, expect, it, mock, spyOn } from 'bun:test';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PortalSelect, PortalSelectOption } from './PortalSelect';

const UNIT_OPTIONS: PortalSelectOption[] = [
  { value: 'g', label: 'Grams' },
  { value: 'kg', label: 'Kilograms' },
  { value: 'l', label: 'Litres' },
];

const DISABLED_FIRST_OPTIONS: PortalSelectOption[] = [
  { value: 'a', label: 'Disabled First', disabled: true },
  { value: 'b', label: 'Enabled Second' },
  { value: 'c', label: 'Enabled Third' },
];

const MULTI_WORD_OPTIONS: PortalSelectOption[] = [
  { value: '1', label: 'Extra Virgin Olive Oil' },
  { value: '2', label: 'Extra Dark Chocolate' },
];

function activeOptionElement(trigger: HTMLElement): HTMLElement | null {
  const id = trigger.getAttribute('aria-activedescendant');
  return id ? document.getElementById(id) : null;
}

describe('PortalSelect keyboard selection', () => {
  it.each([
    ['Enter', 'Space'],
    ['Space', 'Enter'],
    ['Enter', 'Enter'],
    ['Space', 'Space'],
  ] as const)(
    'opens on %s highlighting the enabled selection without committing and commits once on %s',
    async (openKeyName, commitKeyName) => {
      const openKey = openKeyName === 'Space' ? ' ' : 'Enter';
      const commitKey = commitKeyName === 'Space' ? ' ' : 'Enter';
      const onChange = mock(() => {});
      const revealed: string[] = [];
      const scroll = spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
        function (this: HTMLElement) {
          revealed.push(this.id);
        }
      );

      try {
        render(
          <PortalSelect
            ariaLabel="Unit"
            listboxLabel="Units"
            value="kg"
            options={UNIT_OPTIONS}
            onChange={onChange}
          />
        );

        const trigger = screen.getByRole('combobox', { name: 'Unit' });
        trigger.focus();

        let openNotPrevented = true;
        await act(async () => {
          openNotPrevented = fireEvent.keyDown(trigger, { key: openKey });
        });
        expect(openNotPrevented).toBe(false);
        expect(onChange).not.toHaveBeenCalled();

        const selectedOption = screen.getByRole('option', { name: 'Kilograms' });
        expect(screen.getByRole('listbox', { name: 'Units' })).toBeTruthy();
        expect(trigger.getAttribute('aria-activedescendant')).toBe(selectedOption.id);
        expect(revealed).toContain(selectedOption.id);

        if (openKey === ' ') {
          expect(fireEvent.keyUp(trigger, { key: ' ' })).toBe(false);
        }

        fireEvent.keyDown(trigger, { key: 'ArrowDown' });
        expect(activeOptionElement(trigger)?.textContent).toBe('Litres');

        const commitNotPrevented = fireEvent.keyDown(trigger, { key: commitKey });
        expect(commitNotPrevented).toBe(false);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith('l');
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
        expect(document.activeElement).toBe(trigger);

        if (commitKey === ' ') {
          expect(fireEvent.keyUp(trigger, { key: ' ' })).toBe(false);
        }
      } finally {
        scroll.mockRestore();
      }
    }
  );

  it.each([
    ['', 'Enter'],
    ['', ' '],
    ['a', 'Enter'],
    ['a', ' '],
  ] as const)(
    'skips a disabled first option when value is %j and opened with %j',
    async (initialValue, key) => {
      const onChange = mock(() => {});
      render(
        <PortalSelect
          ariaLabel="Choice"
          listboxLabel="Choices"
          value={initialValue}
          options={DISABLED_FIRST_OPTIONS}
          onChange={onChange}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Choice' });
      trigger.focus();

      let notPrevented = true;
      await act(async () => {
        notPrevented = fireEvent.keyDown(trigger, { key });
      });
      expect(notPrevented).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      expect(activeOptionElement(trigger)?.textContent).toBe('Enabled Second');

      // Arrow navigation still skips disabled options.
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(activeOptionElement(trigger)?.textContent).toBe('Enabled Third');
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(activeOptionElement(trigger)?.textContent).toBe('Enabled Second');
      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      expect(activeOptionElement(trigger)?.textContent).toBe('Enabled Third');
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(activeOptionElement(trigger)?.textContent).toBe('Enabled Second');

      expect(fireEvent.keyDown(trigger, { key })).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('b');
      expect(screen.queryByRole('listbox')).toBeNull();
    }
  );

  it.each([
    ['all disabled', [{ value: 'a', label: 'Only Disabled', disabled: true }], 'Enter'],
    ['all disabled', [{ value: 'a', label: 'Only Disabled', disabled: true }], ' '],
    ['empty', [], 'Enter'],
    ['empty', [], ' '],
  ] as const)(
    'opens a %s list with %j without active option or committing',
    async (_label, options, key) => {
      const onChange = mock(() => {});
      render(
        <PortalSelect
          ariaLabel="Empty"
          listboxLabel="Empty options"
          value=""
          options={[...options]}
          onChange={onChange}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Empty' });
      trigger.focus();

      let openNotPrevented = true;
      await act(async () => {
        openNotPrevented = fireEvent.keyDown(trigger, { key });
      });
      expect(openNotPrevented).toBe(false);
      expect(screen.getByRole('listbox', { name: 'Empty options' })).toBeTruthy();
      expect(trigger.hasAttribute('aria-activedescendant')).toBe(false);
      expect(onChange).not.toHaveBeenCalled();

      expect(fireEvent.keyDown(trigger, { key })).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('listbox', { name: 'Empty options' })).toBeTruthy();
    }
  );

  it.each(['Enter', ' '] as const)(
    'prevents repeated %j keydown from committing immediately after opening',
    async (key) => {
      const onChange = mock(() => {});
      render(
        <PortalSelect
          ariaLabel="Unit"
          listboxLabel="Units"
          value="kg"
          options={UNIT_OPTIONS}
          onChange={onChange}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Unit' });
      trigger.focus();

      await act(async () => {
        expect(fireEvent.keyDown(trigger, { key, repeat: false })).toBe(false);
      });
      expect(screen.getByRole('listbox', { name: 'Units' })).toBeTruthy();

      expect(fireEvent.keyDown(trigger, { key, repeat: true })).toBe(false);
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getByRole('listbox', { name: 'Units' })).toBeTruthy();
    }
  );

  it.each([
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
  ])('ignores modified Enter and Space combinations (%p)', (modifier) => {
    const onChange = mock(() => {});
    render(
      <PortalSelect
        ariaLabel="Unit"
        listboxLabel="Units"
        value="kg"
        options={UNIT_OPTIONS}
        onChange={onChange}
      />
    );

    const trigger = screen.getByRole('combobox', { name: 'Unit' });
    trigger.focus();

    expect(fireEvent.keyDown(trigger, { key: ' ', ...modifier })).toBe(true);
    expect(fireEvent.keyDown(trigger, { key: 'Enter', ...modifier })).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(['Enter', ' '] as const)(
    'clears a clearable non-searchable selection with %j',
    async (key) => {
      const onChange = mock(() => {});
      render(
        <PortalSelect
          clearable
          ariaLabel="Unit"
          listboxLabel="Units"
          value="g"
          options={UNIT_OPTIONS}
          onChange={onChange}
        />
      );

      const trigger = screen.getByRole('combobox', { name: 'Unit' });
      trigger.focus();

      await act(async () => {
        fireEvent.keyDown(trigger, { key });
      });
      expect(activeOptionElement(trigger)?.textContent).toBe('Grams');

      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
      expect(activeOptionElement(trigger)?.textContent).toBe('None (Clear)');

      expect(fireEvent.keyDown(trigger, { key })).toBe(false);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('');
      expect(screen.queryByRole('listbox')).toBeNull();
    }
  );

  it('keeps Space as text input and commits with Enter in multi-word searchable controls', async () => {
    const onChange = mock(() => {});

    function Harness() {
      const [value, setValue] = useState('1');
      return (
        <PortalSelect
          searchable
          clearable
          clearAriaLabel="Clear item"
          ariaLabel="Item"
          listboxLabel="Items"
          value={value}
          options={MULTI_WORD_OPTIONS}
          onChange={(next) => {
            onChange(next);
            setValue(next);
          }}
        />
      );
    }

    render(<Harness />);

    const clearBtn = screen.getByRole('button', { name: 'Clear item' });
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('');
    onChange.mockClear();

    const input = screen.getByRole('combobox', { name: 'Item' }) as HTMLInputElement;
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
    });
    expect(screen.getByRole('listbox', { name: 'Items' })).toBeTruthy();

    // Space stays editable when open with no active option.
    expect(fireEvent.keyDown(input, { key: ' ' })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    // Space stays editable when open with an active option.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeOptionElement(input)?.textContent).toBe('Extra Virgin Olive Oil');
    expect(fireEvent.keyDown(input, { key: ' ' })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    // Space stays editable when closed while focus remains on the input.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(fireEvent.keyDown(input, { key: ' ' })).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.change(input, { target: { value: 'Extra Dark' } });
    });
    expect(screen.getAllByRole('option').map((el) => el.textContent)).toEqual([
      'Extra Dark Chocolate',
    ]);
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(activeOptionElement(input)?.textContent).toBe('Extra Dark Chocolate');

    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('2');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(input);
  });
});

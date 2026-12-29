import { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Drawer } from '@base-ui/react/drawer';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { StoreCombobox } from './StoreCombobox';
import { api } from '../../api/client';

const spyOnSearch = () => vi.spyOn(api.firefly, 'searchExpenseAccounts');

describe('StoreCombobox', () => {
  let search: ReturnType<typeof spyOnSearch>;

  beforeEach(() => {
    search = spyOnSearch().mockResolvedValue([]);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('renders input with placeholder and initial value hint', () => {
    render(
      <StoreCombobox
        value={101}
        accountNameHint="Conad Superstore"
        onChange={vi.fn()}
      />
    );

    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('Conad Superstore');
  });

  it('resolves account name asynchronously when hint is omitted', async () => {
    vi.spyOn(api.firefly, 'getExpenseAccount').mockResolvedValue({
      id: 102,
      name: 'Coop Italia',
      active: true,
    });

    render(<StoreCombobox value={102} onChange={vi.fn()} />);

    await waitFor(() => {
      const input = screen.getByRole('combobox') as HTMLInputElement;
      expect(input.value).toBe('Coop Italia');
    });
  });

  it('updates and resolves account name when value prop changes without hint', async () => {
    vi.spyOn(api.firefly, 'getExpenseAccount').mockImplementation(async (id: number) => {
      if (id === 101) return { id, name: 'First Account', active: true };
      if (id === 102) return { id, name: 'Second Account', active: true };
      throw new Error(`Unexpected expense account ${id}`);
    });

    const { rerender } = render(<StoreCombobox value={101} onChange={vi.fn()} />);

    await waitFor(() => {
      const input = screen.getByRole('combobox') as HTMLInputElement;
      expect(input.value).toBe('First Account');
    });

    // Rerender with value changed to 102 without hint
    rerender(<StoreCombobox value={102} onChange={vi.fn()} />);

    await waitFor(() => {
      const input = screen.getByRole('combobox') as HTMLInputElement;
      expect(input.value).toBe('Second Account');
    });
  });

  it('debounces search requests and renders matching results', async () => {
    search.mockResolvedValue([
      { id: 101, name: 'Conad Via Roma' },
      { id: 102, name: 'Conad City' },
    ]);

    render(<StoreCombobox value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Conad' } });

    // Should not call immediately before debounce time (150ms)
    expect(search).not.toHaveBeenCalled();

    await waitFor(
      () => {
        expect(search).toHaveBeenCalledWith(
          'Conad',
          20,
          expect.any(AbortSignal)
        );
      },
      { timeout: 500 }
    );

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Conad Via Roma/ })).toBeTruthy();
      expect(screen.getByRole('option', { name: /Conad City/ })).toBeTruthy();
    });
  });

  it('selects option on click and invokes onChange with id and name', async () => {
    search.mockResolvedValue([
      { id: 101, name: 'Conad Via Roma' },
    ]);

    const handleChange = vi.fn();
    render(<StoreCombobox value={null} onChange={handleChange} />);

    const input = screen.getByRole('combobox');
    // A real user types into a focused input, so handleSelect's refocus is a no-op.
    act(() => { input.focus(); });
    fireEvent.change(input, { target: { value: 'Conad' } });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Conad Via Roma/ })).toBeTruthy();
    });

    const option = screen.getByRole('option');
    fireEvent.mouseDown(option);

    expect(handleChange).toHaveBeenCalledWith(101, 'Conad Via Roma');
    expect((input as HTMLInputElement).value).toBe('Conad Via Roma');
    expect(search).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('clears selection when clear button is clicked without triggering search or opening dropdown', () => {
    const handleChange = vi.fn();
    render(
      <StoreCombobox
        value={101}
        accountNameHint="Conad Via Roma"
        onChange={handleChange}
      />
    );

    const clearButton = screen.getByLabelText('Clear selection');
    fireEvent.click(clearButton);

    expect(handleChange).toHaveBeenCalledWith(null, '');
    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(search).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.queryByText(/Searching Firefly accounts/i)).toBeNull();
  });

  it('supports keyboard navigation with Arrow keys and Enter', async () => {
    search.mockResolvedValue([
      { id: 101, name: 'First Store' },
      { id: 102, name: 'Second Store' },
    ]);

    const handleChange = vi.fn();
    render(<StoreCombobox value={null} onChange={handleChange} />);

    const input = screen.getByRole('combobox');
    act(() => { input.focus(); });
    fireEvent.change(input, { target: { value: 'Store' } });

    await waitFor(() => {
      expect(screen.getByRole('option', { name: /First Store/ })).toBeTruthy();
    });

    // ArrowDown to move to second item
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    // Enter to select active item
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(handleChange).toHaveBeenCalledWith(102, 'Second Store');
    expect(search).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('reverts unselected text on blur/escape', async () => {
    render(
      <StoreCombobox
        value={101}
        accountNameHint="Original Store"
        onChange={vi.fn()}
      />
    );

    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Unfinished query' } });
    expect(input.value).toBe('Unfinished query');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('Original Store');
  });

  it('renders empty state when no accounts match query', async () => {
    render(<StoreCombobox value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'UnknownPlace' } });

    await waitFor(() => {
      expect(screen.getByText('No matching stores found in Firefly III.')).toBeTruthy();
    });
  });

  it('does not trigger search or open dropdown on focus when input is empty', () => {
    render(<StoreCombobox value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    fireEvent.focus(input);

    expect(search).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('resets results and closes dropdown when input text is cleared', async () => {
    search.mockResolvedValue([
      { id: 101, name: 'Conad' },
    ]);

    render(<StoreCombobox value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Conad' } });

    await waitFor(() => {
      expect(screen.getByText('Conad')).toBeTruthy();
    });

    fireEvent.change(input, { target: { value: '' } });

    expect(screen.queryByText('Conad')).toBeNull();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('displays calm error UI with retry action on search failure', async () => {
    search.mockRejectedValue(
      new Error('Failed to connect to Firefly III')
    );

    render(<StoreCombobox value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'FailQuery' } });

    await waitFor(() => {
      expect(screen.getByText('Failed to connect to Firefly III')).toBeTruthy();
      expect(screen.getByText('Retry')).toBeTruthy();
    });
  });

  it('closes only the suggestions listbox on first Escape inside a Base UI Drawer', async () => {
    search.mockResolvedValue([{ id: 101, name: 'Conad Via Roma' }]);

    function DrawerHarness() {
      const [open, setOpen] = useState(true);
      return (
        <Drawer.Root open={open} onOpenChange={setOpen}>
          <Drawer.Portal>
            <Drawer.Viewport>
              <Drawer.Popup>
                <Drawer.Content>
                  <Drawer.Title>Price Drawer</Drawer.Title>
                  <StoreCombobox value={null} onChange={vi.fn()} />
                </Drawer.Content>
              </Drawer.Popup>
            </Drawer.Viewport>
          </Drawer.Portal>
        </Drawer.Root>
      );
    }

    render(<DrawerHarness />);
    const input = screen.getByRole('combobox');
    act(() => { input.focus(); });
    fireEvent.change(input, { target: { value: 'Conad' } });

    await waitFor(() => {
      expect(screen.getByRole('listbox', { name: 'Store suggestions' })).toBeTruthy();
    });

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Store suggestions' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

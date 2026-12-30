import { useState } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import { Product } from '../../types';
import { ItemEditorModal } from './ItemEditorModal';

describe('ItemEditorModal', () => {
  beforeEach(() => {
    vi.spyOn(api.products, 'listBrands').mockResolvedValue([]);
    vi.spyOn(api.firefly, 'getCategories').mockResolvedValue([]);
    vi.spyOn(api.tags, 'list').mockResolvedValue([]);
    vi.spyOn(api.tags, 'listImplications').mockResolvedValue([]);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('previews and saves a comma unit size without truncating malformed input', async () => {
    const create = vi.spyOn(api.products, 'create').mockResolvedValue({ id: 1, name: 'Pasta' } as Product);
    await act(async () => {
      render(<ItemEditorModal isOpen initialName="Pasta" onClose={vi.fn()} onSaved={vi.fn()} />);
    });
    const size = screen.getByLabelText('Size / Unit');
    const save = screen.getByRole('button', { name: 'Create Item' });
    fireEvent.change(size, { target: { value: '15,,5' } });
    expect(size.getAttribute('aria-invalid')).toBe('true');
    fireEvent.click(save);
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(size, { target: { value: '15,50' } });
    expect(screen.getByText('Pasta 15.5g')).toBeTruthy();
    await act(async () => { fireEvent.click(save); });
    expect(create.mock.calls[0][0].unit_size).toBe(15.5);
  });

  it('keeps the opened listbox inside the modal and closes it before the editor', async () => {
    const onClose = vi.fn();
    await act(async () => {
      render(<ItemEditorModal isOpen onClose={onClose} onSaved={vi.fn()} />);
    });

    const dialog = screen.getByRole('dialog');
    const brand = screen.getByRole('combobox', { name: 'Brand' });
    fireEvent.focus(brand);
    const list = screen.getByRole('listbox', { name: 'Brands' });
    expect(dialog.contains(list)).toBe(true);
    expect(brand.getAttribute('aria-controls')).toBe(list.id);
    fireEvent.keyDown(brand, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(brand, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('only closes for a click that starts and ends on the backdrop', async () => {
    const onClose = vi.fn();
    await act(async () => {
      render(<ItemEditorModal isOpen onClose={onClose} onSaved={vi.fn()} />);
    });

    const backdrop = screen.getByRole('dialog');
    const input = screen.getByPlaceholderText(/Fusilli Integrali Bio/);

    fireEvent.pointerDown(input);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(input);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('uses the touch release position when the backdrop captures the pointer', async () => {
    const onClose = vi.fn();
    await act(async () => {
      render(<ItemEditorModal isOpen onClose={onClose} onSaved={vi.fn()} />);
    });

    const backdrop = screen.getByRole('dialog');
    const input = screen.getByPlaceholderText(/Fusilli Integrali Bio/);
    const elementFromPoint = vi.spyOn(document, 'elementFromPoint');

    try {
      elementFromPoint
        .mockReturnValueOnce(input)
        .mockReturnValueOnce(backdrop)
        .mockReturnValueOnce(backdrop);

      fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
      fireEvent.pointerUp(backdrop, { pointerType: 'touch', clientX: 100, clientY: 100 });
      fireEvent.click(backdrop);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.pointerDown(input, { pointerType: 'touch' });
      fireEvent.pointerUp(input, { pointerType: 'touch', clientX: 10, clientY: 10 });
      fireEvent.click(input);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
      fireEvent.pointerCancel(backdrop, { pointerType: 'touch' });
      fireEvent.click(backdrop);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.pointerDown(backdrop, { pointerType: 'touch' });
      fireEvent.pointerUp(backdrop, { pointerType: 'touch', clientX: 10, clientY: 10 });
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      elementFromPoint.mockRestore();
    }
  });

  it('focuses the name input on open and ignores Escape and backdrop while saving', async () => {
    let resolveCreate: ((product: Product) => void) | undefined;
    vi.spyOn(api.products, 'create').mockReturnValue(
      new Promise<Product>(resolve => {
        resolveCreate = resolve;
      })
    );
    const onClose = vi.fn();
    await act(async () => {
      render(<ItemEditorModal isOpen onClose={onClose} onSaved={vi.fn()} />);
    });

    const backdrop = screen.getByRole('dialog');
    const input = screen.getByPlaceholderText(/Fusilli Integrali Bio/);
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();

    fireEvent.change(input, { target: { value: 'Pasta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();

    await act(async () => {
      resolveCreate?.({ id: 1, name: 'Pasta' } as Product);
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('focuses the name input when reopened after closing the propagation prompt', async () => {
    const product = { id: 5, name: 'Fusilli', tags: [] } as unknown as Product;
    vi.spyOn(api.products, 'update').mockResolvedValue({
      ...product,
      affected_firefly_count: 2,
    } as Product);
    const props = { editingProduct: product, onClose: vi.fn(), onSaved: vi.fn() };
    const { rerender } = render(<ItemEditorModal isOpen {...props} />);
    await act(async () => {});

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    });
    expect(screen.getByText('Propagate changes to Firefly III?')).toBeTruthy();

    await act(async () => {
      rerender(<ItemEditorModal isOpen={false} {...props} />);
    });
    await act(async () => {
      rerender(<ItemEditorModal isOpen {...props} />);
    });
    expect((document.activeElement as HTMLInputElement | null)?.placeholder).toMatch(
      /Fusilli Integrali Bio/
    );
  });

  it('picks brand, category and measure from portal dropdowns', async () => {
    vi.spyOn(api.products, 'listBrands').mockResolvedValue([
      { id: 7, name: 'Barilla', is_private_label: false },
    ]);
    vi.spyOn(api.firefly, 'getCategories').mockResolvedValue([{ id: 3, name: 'Groceries' }]);
    const create = vi
      .spyOn(api.products, 'create')
      .mockResolvedValue({ id: 1, name: 'Fusilli' } as Product);
    const onClose = vi.fn();
    await act(async () => {
      render(
        <ItemEditorModal
          isOpen
          initialName="Fusilli"
          initialCategoryName="Imported"
          onClose={onClose}
          onSaved={vi.fn()}
        />
      );
    });

    const category = screen.getByRole('combobox', { name: 'Firefly Category' }) as HTMLInputElement;
    expect(category.value).toBe('Imported');

    fireEvent.focus(screen.getByRole('combobox', { name: 'Brand' }));
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Barilla' }));

    fireEvent.focus(category);
    expect(screen.getByRole('listbox', { name: 'Firefly categories' })).toBeTruthy();
    fireEvent.keyDown(category, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Firefly categories' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.focus(category);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Groceries' }));

    fireEvent.click(screen.getByRole('combobox', { name: 'Measure' }));
    fireEvent.mouseDown(screen.getByRole('option', { name: 'kg' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        brand_id: 7,
        firefly_category_id: 3,
        firefly_category_name: 'Groceries',
        default_unit: 'kg',
      })
    );
  });

  it('supports Enter and Space selection inside the modal, keeps Space editable in search, and returns focus on Escape', async () => {
    vi.spyOn(api.products, 'listBrands').mockResolvedValue([
      { id: 7, name: 'De Cecco', is_private_label: false },
      { id: 8, name: 'La Molisana', is_private_label: false },
    ]);
    const create = vi.spyOn(api.products, 'create');
    const onClose = vi.fn();

    function ModalHarness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open Editor
          </button>
          <ItemEditorModal
            isOpen={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            onSaved={vi.fn()}
          />
        </>
      );
    }

    render(<ModalHarness />);
    const openBtn = screen.getByRole('button', { name: 'Open Editor' });
    openBtn.focus();
    await act(async () => {
      fireEvent.click(openBtn);
    });

    expect(screen.getByRole('dialog')).toBeTruthy();

    // Non-searchable Measure select: Enter opens highlighting current selection ('g').
    const measure = screen.getByRole('combobox', { name: 'Measure' });
    measure.focus();
    let measureEnterNotPrevented = true;
    await act(async () => {
      measureEnterNotPrevented = fireEvent.keyDown(measure, { key: 'Enter' });
    });
    expect(measureEnterNotPrevented).toBe(false);
    expect(create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    const activeOptionText = (el: HTMLElement) =>
      document.getElementById(el.getAttribute('aria-activedescendant') ?? '')?.textContent;

    expect(screen.getByRole('listbox', { name: 'Measure units' })).toBeTruthy();
    expect(activeOptionText(measure)).toBe('g (→ €/kg)');

    fireEvent.keyDown(measure, { key: 'ArrowDown' });
    expect(activeOptionText(measure)).toBe('kg');

    // Space commits highlighted option once and closes only the listbox.
    expect(fireEvent.keyDown(measure, { key: ' ' })).toBe(false);
    expect(fireEvent.keyUp(measure, { key: ' ' })).toBe(false);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(measure.textContent?.trim()).toBe('kg');
    expect(document.activeElement).toBe(measure);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Space reopens highlighting the committed selection; Escape closes only the listbox.
    await act(async () => {
      expect(fireEvent.keyDown(measure, { key: ' ' })).toBe(false);
    });
    expect(activeOptionText(measure)).toBe('kg');
    fireEvent.keyDown(measure, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    // Searchable Brand select: Space stays editable, Enter commits multi-word match without closing modal.
    const brand = screen.getByRole('combobox', { name: 'Brand' }) as HTMLInputElement;
    await act(async () => {
      brand.focus();
      fireEvent.focus(brand);
    });
    expect(fireEvent.keyDown(brand, { key: ' ' })).toBe(true);
    await act(async () => {
      fireEvent.change(brand, { target: { value: 'De Cecco' } });
    });
    fireEvent.keyDown(brand, { key: 'ArrowDown' });
    expect(activeOptionText(brand)).toBe('De Cecco');
    expect(fireEvent.keyDown(brand, { key: 'Enter' })).toBe(false);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(brand.value).toBe('De Cecco');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Escape when no listbox is open closes the modal and returns focus to opener.
    fireEvent.keyDown(brand, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(openBtn);
  });
});
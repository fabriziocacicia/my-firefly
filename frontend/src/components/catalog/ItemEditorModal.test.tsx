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
});
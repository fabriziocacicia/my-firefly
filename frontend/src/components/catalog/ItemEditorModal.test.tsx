import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ItemEditorModal } from './ItemEditorModal';

vi.mock('../../api/client', () => ({
  api: {
    products: { listBrands: vi.fn().mockResolvedValue([]) },
    firefly: { getCategories: vi.fn().mockResolvedValue([]) },
    tags: {
      list: vi.fn().mockResolvedValue([]),
      listImplications: vi.fn().mockResolvedValue([]),
    },
  },
}));

describe('ItemEditorModal', () => {
  it('only closes for a click that starts and ends on the backdrop', () => {
    const onClose = vi.fn();
    render(<ItemEditorModal isOpen onClose={onClose} onSaved={vi.fn()} />);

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
});
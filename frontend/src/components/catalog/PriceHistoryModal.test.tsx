import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../../api/client';
import { Product } from '../../types';
import { PriceHistoryModal } from './PriceHistoryModal';

describe('PriceHistoryModal', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('closes on Escape and moves focus into the dialog', async () => {
    vi.spyOn(api.prices, 'getHistory').mockResolvedValue({ analysis: null, records: [] });
    const onClose = vi.fn();
    await act(async () => {
      render(
        <PriceHistoryModal
          isOpen
          product={{ id: 1, name: 'Pasta' } as Product}
          onClose={onClose}
          onDataChanged={vi.fn()}
        />
      );
    });

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close modal' }));

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

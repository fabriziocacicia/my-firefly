import { describe, expect, it } from 'bun:test';
import { reconcileVisibleStoreIds } from './storeVisibilityUtils';

describe('reconcileVisibleStoreIds', () => {
  it('shows every store on first load', () => {
    expect(reconcileVisibleStoreIds([], null, [1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('keeps unchecked stores hidden when a new store appears', () => {
    expect(reconcileVisibleStoreIds([1, 3], [1, 2, 3], [1, 2, 3, 4])).toEqual([1, 3, 4]);
  });

  it('keeps unchecked stores hidden when another store disappears', () => {
    expect(reconcileVisibleStoreIds([1, 3], [1, 2, 3], [2, 3])).toEqual([3]);
  });

  it('keeps an empty selection empty except for newly appearing stores', () => {
    expect(reconcileVisibleStoreIds([], [1, 2], [1, 2, 3])).toEqual([3]);
  });

  it('falls back to every store when all visible stores disappear', () => {
    expect(reconcileVisibleStoreIds([1], [1, 2, 3], [2, 3])).toEqual([2, 3]);
  });
});

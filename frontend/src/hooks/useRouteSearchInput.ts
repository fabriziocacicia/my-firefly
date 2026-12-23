import { useCallback, useEffect, useRef, useState } from 'react';

export function useRouteSearchInput(filters: { q?: string }, commit: (q: string) => void) {
  const [search, setSearch] = useState(filters.q ?? '');
  const timer = useRef<number | undefined>(undefined);
  const cancelPendingSearch = useCallback(() => window.clearTimeout(timer.current), []);

  // Back/Forward can change just the filters, leaving the path and q unchanged.
  useEffect(() => {
    setSearch(filters.q ?? '');
    return cancelPendingSearch;
  }, [filters, cancelPendingSearch]);

  const handleSearchChange = (text: string) => {
    setSearch(text);
    cancelPendingSearch();
    timer.current = window.setTimeout(() => commit(text), 200);
  };

  return { search, handleSearchChange, cancelPendingSearch };
}

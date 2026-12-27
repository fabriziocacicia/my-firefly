export const DEFAULT_VIRTUALIZER_INITIAL_RECT = {
  width: 800,
  height: 600,
} as const;

export interface MockViewportOptions {
  width: number;
  height: number;
  coarsePointer?: boolean;
}

function evaluateMediaClause(clause: string, opts: Required<MockViewportOptions>): boolean {
  const trimmed = clause.trim();
  const maxWidth = trimmed.match(/\(max-width:\s*(\d+)px\)/);
  const minWidth = trimmed.match(/\(min-width:\s*(\d+)px\)/);
  const maxHeight = trimmed.match(/\(max-height:\s*(\d+)px\)/);
  const minHeight = trimmed.match(/\(min-height:\s*(\d+)px\)/);
  const pointerCoarse = /\(pointer:\s*coarse\)/.test(trimmed);
  const pointerFine = /\(pointer:\s*fine\)/.test(trimmed);

  if (maxWidth && opts.width > Number(maxWidth[1])) return false;
  if (minWidth && opts.width < Number(minWidth[1])) return false;
  if (maxHeight && opts.height > Number(maxHeight[1])) return false;
  if (minHeight && opts.height < Number(minHeight[1])) return false;
  if (pointerCoarse && !opts.coarsePointer) return false;
  if (pointerFine && opts.coarsePointer) return false;
  return true;
}

function matchesMediaQuery(query: string, opts: Required<MockViewportOptions>): boolean {
  const orBranches = query.split(',');
  return orBranches.some((branch) => {
    const trimmed = branch.trim();
    const notMatch = trimmed.match(/^(.+?)\s+and\s+\(not\s*\((.+)\)\)$/);
    if (notMatch) {
      const positive = notMatch[1].split(/\s+and\s+/).every((part) => evaluateMediaClause(part, opts));
      const negated = notMatch[2].split(/\s+and\s+/).every((part) => evaluateMediaClause(part, opts));
      return positive && !negated;
    }
    return trimmed.split(/\s+and\s+/).every((part) => evaluateMediaClause(part, opts));
  });
}

export function mockViewport(options: MockViewportOptions): () => void {
  const resolved: Required<MockViewportOptions> = {
    width: options.width,
    height: options.height,
    coarsePointer: options.coarsePointer ?? false,
  };

  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  const originalMatchMedia = window.matchMedia;

  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: resolved.width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: resolved.height,
  });

  window.matchMedia = ((query: string): MediaQueryList => ({
    matches: matchesMediaQuery(query, resolved),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;

  return () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    window.matchMedia = originalMatchMedia;
  };
}

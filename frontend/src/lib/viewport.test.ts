import { afterEach, describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import {
  DESKTOP_SHELL_MEDIA_QUERY,
  MOBILE_SHELL_MEDIA_QUERY,
  WIDE_DESKTOP_MEDIA_QUERY,
  isMobileShellViewport,
  isVirtualKeyboardOpen,
  isWideDesktopViewport,
} from './viewport';
import { matchesMediaQuery, mockViewport } from '../test/testUtils';

describe('viewport shell classification', () => {
  let restore: (() => void) | undefined;

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it('classifies key reference viewports consistently', () => {
    // iPhone 16 Pro Max portrait
    restore = mockViewport({ width: 440, height: 956, coarsePointer: true });
    expect(isMobileShellViewport()).toBe(true);
    expect(isWideDesktopViewport()).toBe(false);
    restore();

    // iPhone 16 Pro Max landscape (coarse pointer, short height)
    restore = mockViewport({ width: 956, height: 440, coarsePointer: true });
    expect(isMobileShellViewport()).toBe(true);
    expect(isWideDesktopViewport()).toBe(false);
    restore();

    // Short desktop window (fine pointer, wide enough)
    restore = mockViewport({ width: 956, height: 440, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    expect(isWideDesktopViewport()).toBe(false);
    restore();

    // Narrow tablet/desktop split window (icon rail)
    restore = mockViewport({ width: 768, height: 800, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    expect(isWideDesktopViewport()).toBe(false);
    restore();

    // Wide desktop threshold (collapsible sidebar)
    restore = mockViewport({ width: 1024, height: 768, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    expect(isWideDesktopViewport()).toBe(true);
    restore();

    // Large desktop monitor
    restore = mockViewport({ width: 1440, height: 900, coarsePointer: false });
    expect(isMobileShellViewport()).toBe(false);
    expect(isWideDesktopViewport()).toBe(true);
    restore();
    restore = undefined;
  });

  it('keeps mobile-shell and desktop-shell mutually exclusive and exhaustive', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 320, max: 2560 }),
        fc.integer({ min: 240, max: 1600 }),
        fc.boolean(),
        (width, height, coarsePointer) => {
          const opts = { width, height, coarsePointer };
          const isMobile = matchesMediaQuery(MOBILE_SHELL_MEDIA_QUERY, opts);
          const isDesktop = matchesMediaQuery(DESKTOP_SHELL_MEDIA_QUERY, opts);
          expect(isMobile).not.toBe(isDesktop);

          const isWide = matchesMediaQuery(WIDE_DESKTOP_MEDIA_QUERY, opts);
          expect(isWide).toBe(width >= 1024);
        }
      ),
      { numRuns: 200 }
    );
  });
});

describe('isVirtualKeyboardOpen', () => {
  it('detects keyboard when effective visualViewport height drops below 80%', () => {
    expect(
      isVirtualKeyboardOpen({
        innerHeight: 956,
        visualViewport: { height: 550, scale: 1 } as VisualViewport,
      })
    ).toBe(true);

    expect(
      isVirtualKeyboardOpen({
        innerHeight: 956,
        visualViewport: { height: 900, scale: 1 } as VisualViewport,
      })
    ).toBe(false);
  });

  it('does not misfire on pinch-zoom when scaled height still matches layout viewport', () => {
    expect(
      isVirtualKeyboardOpen({
        innerHeight: 956,
        visualViewport: { height: 478, scale: 2 } as VisualViewport,
      })
    ).toBe(false);
  });

  it('returns false when visualViewport is unavailable or innerHeight is non-positive', () => {
    expect(isVirtualKeyboardOpen({ innerHeight: 956, visualViewport: null })).toBe(false);
    expect(
      isVirtualKeyboardOpen({
        innerHeight: 0,
        visualViewport: { height: 0, scale: 1 } as VisualViewport,
      })
    ).toBe(false);
    expect(isVirtualKeyboardOpen(undefined)).toBe(false);
  });

  it('satisfies threshold and pinch-zoom invariance across arbitrary viewports', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 300, max: 1600 }),
        fc.integer({ min: 100, max: 1600 }),
        fc.double({ min: 1, max: 4, noNaN: true }),
        (innerHeight, vvHeight, scale) => {
          const result = isVirtualKeyboardOpen({
            innerHeight,
            visualViewport: { height: vvHeight, scale } as VisualViewport,
          });
          expect(result).toBe(vvHeight * scale < innerHeight * 0.8);
        }
      ),
      { numRuns: 200 }
    );
  });
});

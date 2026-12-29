import { useEffect, useState } from 'react';

export const MOBILE_SHELL_MEDIA_QUERY =
  '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';

export const DESKTOP_SHELL_MEDIA_QUERY =
  '(min-width: 768px) and (not ((pointer: coarse) and (max-height: 500px)))';

export const WIDE_DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

export const VIRTUAL_KEYBOARD_HEIGHT_RATIO = 0.8;

export function isMobileShellViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(MOBILE_SHELL_MEDIA_QUERY).matches;
  }
  return window.innerWidth < 768;
}

export function isWideDesktopViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(WIDE_DESKTOP_MEDIA_QUERY).matches;
  }
  return window.innerWidth >= 1024;
}

export function useIsWideDesktop(): boolean {
  const [isWide, setIsWide] = useState<boolean>(() => isWideDesktopViewport());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia(WIDE_DESKTOP_MEDIA_QUERY);
    setIsWide(mq.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsWide(event.matches);
    };

    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  return isWide;
}

export function isVirtualKeyboardOpen(win: Pick<Window, 'innerHeight' | 'visualViewport'> | undefined = typeof window !== 'undefined' ? window : undefined): boolean {
  if (!win || !win.visualViewport || win.innerHeight <= 0) {
    return false;
  }
  const vv = win.visualViewport;
  const effectiveHeight = vv.height * (vv.scale || 1);
  return effectiveHeight < win.innerHeight * VIRTUAL_KEYBOARD_HEIGHT_RATIO;
}

export function useVirtualKeyboardOpen(enabled = true): boolean {
  const [isOpen, setIsOpen] = useState<boolean>(() =>
    enabled ? isVirtualKeyboardOpen() : false
  );

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !window.visualViewport) {
      setIsOpen(false);
      return;
    }

    const vv = window.visualViewport;
    const update = () => {
      setIsOpen(isVirtualKeyboardOpen(window));
    };

    update();
    vv.addEventListener('resize', update);
    window.addEventListener('resize', update);
    return () => {
      vv.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
    };
  }, [enabled]);

  return isOpen;
}

export function useIsMobileShell(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => isMobileShellViewport());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia(MOBILE_SHELL_MEDIA_QUERY);
    setIsMobile(mq.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches);
    };

    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handleChange);
      return () => mq.removeEventListener('change', handleChange);
    }
    mq.addListener(handleChange);
    return () => mq.removeListener(handleChange);
  }, []);

  return isMobile;
}

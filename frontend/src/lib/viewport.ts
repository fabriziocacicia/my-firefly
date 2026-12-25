import { useEffect, useState } from 'react';

export const MOBILE_SHELL_MEDIA_QUERY =
  '(max-width: 767px), (pointer: coarse) and (max-height: 500px)';

export const DESKTOP_SHELL_MEDIA_QUERY =
  '(min-width: 768px) and (not ((pointer: coarse) and (max-height: 500px)))';

export function isMobileShellViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(MOBILE_SHELL_MEDIA_QUERY).matches;
  }
  return window.innerWidth < 768;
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

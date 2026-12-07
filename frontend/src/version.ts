export const UNKNOWN_APP_VERSION = '0.0.0-unknown';

export function resolveAppVersion(injectedVersion?: string): string {
  const trimmed = injectedVersion?.trim();
  return trimmed ? trimmed : UNKNOWN_APP_VERSION;
}

export const APP_VERSION: string = resolveAppVersion(
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : undefined,
);

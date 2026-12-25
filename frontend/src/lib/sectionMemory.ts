import type { AppTab } from '../types';

export type NavSection = Exclude<AppTab, 'stores'>;

export interface SectionLocation {
  pathname: string;
  search: Record<string, unknown>;
}

export const SECTION_DEFAULTS: Record<NavSection, string> = {
  'al-volo': '/al-volo',
  workbench: '/workbench',
  catalog: '/catalog/items',
  'accounts-and-chains': '/accounts/expenses',
  workflows: '/workflows',
  'music-orders': '/music/new',
};

export function normalizeSection(tab: AppTab): NavSection {
  return tab === 'stores' ? 'accounts-and-chains' : tab;
}

export function getSectionFromPathname(pathname: string): NavSection | null {
  if (pathname === '/al-volo' || pathname.startsWith('/al-volo/')) {
    return 'al-volo';
  }
  if (pathname === '/workbench' || pathname.startsWith('/workbench/')) {
    return 'workbench';
  }
  if (pathname === '/catalog' || pathname.startsWith('/catalog/')) {
    return 'catalog';
  }
  if (
    pathname === '/accounts' ||
    pathname.startsWith('/accounts/') ||
    pathname === '/stores' ||
    pathname.startsWith('/stores/')
  ) {
    return 'accounts-and-chains';
  }
  if (pathname === '/workflows' || pathname.startsWith('/workflows/')) {
    return 'workflows';
  }
  if (pathname === '/music' || pathname.startsWith('/music/')) {
    return 'music-orders';
  }
  return null;
}

export function resolveSectionNavigationTarget(
  targetTab: AppTab,
  currentPathname: string,
  memory: Partial<Record<NavSection, SectionLocation>>
): SectionLocation {
  const targetSection = normalizeSection(targetTab);
  const currentSection = getSectionFromPathname(currentPathname);

  // Clicking the currently active section resets it back to its section default root.
  if (currentSection === targetSection) {
    return { pathname: SECTION_DEFAULTS[targetSection], search: {} };
  }

  return (
    memory[targetSection] ?? {
      pathname: SECTION_DEFAULTS[targetSection],
      search: {},
    }
  );
}

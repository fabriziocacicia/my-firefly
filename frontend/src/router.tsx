import React, { lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createLazyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  useLocation,
  useRouter,
  useRouterState,
  type RouterHistory,
} from '@tanstack/react-router';
import { Navbar } from './components/Navbar';
import { LazyPageBoundary } from './components/common/LazyPageBoundary';
import { SessionExpiredBanner } from './components/shell/SessionExpiredBanner';
import type { AccountFilter } from './components/accounts/roleUtils';
import type {
  AccountsRouteSearch,
  AccountsRouteTab,
} from './pages/AccountsAndChainsPage';
import { AlVoloPage } from './pages/AlVoloPage';
import type { CatalogRouteSearch, CatalogTab } from './pages/CatalogPage';
import { ReceiptWorkbenchPage } from './pages/ReceiptWorkbenchPage';
import { isMobileShellViewport } from './lib/viewport';
import {
  getSectionFromPathname,
  resolveSectionNavigationTarget,
  type NavSection,
  type SectionLocation,
} from './lib/sectionMemory';
import type { AppTab } from './types';
import { APP_VERSION } from './version';

const LazyAccountsAndChainsPage = lazy(() =>
  import('./pages/AccountsAndChainsPage').then((page) => ({
    default: page.AccountsAndChainsPage,
  }))
);

const LazyCatalogPage = lazy(() =>
  import('./pages/CatalogPage').then((page) => ({
    default: page.CatalogPage,
  }))
);

const VALID_ACCOUNT_FILTERS = new Set<AccountFilter>([
  'all',
  'unclassified',
  'chains',
  'local_business',
  'ecommerce',
  'service',
  'music_store',
  'person',
]);

function searchText(value: unknown): string | undefined {
  // Direct links may contain unquoted numbers or booleans parsed by the router.
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function validateCatalogSearch(search: Record<string, unknown>): CatalogRouteSearch {
  const result: CatalogRouteSearch = { q: searchText(search.q), cat: searchText(search.cat) };
  const ids = typeof search.tagIds === 'string' ? search.tagIds.split(',') : search.tagIds;
  const tagIds = (Array.isArray(ids) ? ids : [ids])
    .filter(id => typeof id === 'number' || typeof id === 'string')
    .map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0);
  if (tagIds.length) result.tagIds = tagIds;
  switch (search.status) {
    case 'linked':
    case 'ignored':
    case 'unassociated':
    case 'needs_attention':
      result.status = search.status;
  }
  if (typeof search.start === 'string' && search.start.trim()) result.start = search.start;
  if (typeof search.end === 'string' && search.end.trim()) result.end = search.end;
  if (search.productId !== undefined && search.productId !== '') {
    const num = Number(search.productId);
    if (Number.isFinite(num) && num > 0) result.productId = num;
  }
  return result;
}

function validateAccountsSearch(search: Record<string, unknown>): AccountsRouteSearch {
  const result: AccountsRouteSearch = { q: searchText(search.q) };
  if (
    typeof search.filter === 'string' &&
    VALID_ACCOUNT_FILTERS.has(search.filter as AccountFilter)
  ) {
    result.filter = search.filter as AccountFilter;
  }
  return result;
}

function defaultLandingPath(): '/al-volo' | '/workbench' {
  return isMobileShellViewport() ? '/al-volo' : '/workbench';
}

export const AppFooter: React.FC<{ version?: string }> = ({ version = APP_VERSION }) => (
  <footer className="border-t border-slate-200 py-6 bg-white text-center text-xs text-slate-500">
    Firefly III Companion Hub v{version} • Local Database: SQLite • API: FastAPI & Python 3
  </footer>
);

function RootLayout() {
  const location = useLocation();
  const router = useRouter();
  const sectionMemoryRef = useRef<Partial<Record<NavSection, SectionLocation>>>({});
  const [searchReset, setSearchReset] = useState(0);

  const currentSection = getSectionFromPathname(location.pathname);

  const isSectionTransitioning = useRouterState({
    select: (s) => {
      const resolvedPath = s.resolvedLocation?.pathname;
      return resolvedPath !== undefined &&
        getSectionFromPathname(s.location.pathname) !== getSectionFromPathname(resolvedPath);
    },
  });

  useEffect(() => {
    if (currentSection) {
      sectionMemoryRef.current[currentSection] = {
        pathname: location.pathname,
        search: location.search,
      };
    }
  }, [currentSection, location.pathname, location.search]);

  const activeTab: AppTab = currentSection ?? 'workbench';

  const handleTabChange = (tab: AppTab) => {
    // A pending debounce has no URL state to clear on an explicit section reset.
    if (tab === currentSection && (tab === 'catalog' || tab === 'accounts-and-chains')) {
      setSearchReset(value => value + 1);
    }
    const target = resolveSectionNavigationTarget(
      tab,
      location.pathname,
      sectionMemoryRef.current
    );
    router.navigate({ to: target.pathname, search: target.search });
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <SessionExpiredBanner />
      <Navbar activeTab={activeTab} onTabChange={handleTabChange} />
      <main className="flex-1">
        {isSectionTransitioning ? (
          <RoutePendingFallback />
        ) : (
          /* Key remounts the boundary on section changes so a failed page error clears when navigating away. */
          <LazyPageBoundary key={`${activeTab}:${searchReset}`}>
            <Outlet />
          </LazyPageBoundary>
        )}
      </main>
      <AppFooter />
    </div>
  );
}

function RouteErrorFallback() {
  return (
    <div role="alert" className="px-4 py-12 text-center text-sm text-rose-800">
      <p>Something went wrong on this page. Reload the app to try again.</p>
      <button
        type="button"
        className="mt-3 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700"
        onClick={() => window.location.reload()}
      >
        Reload app
      </button>
    </div>
  );
}

function RoutePendingFallback() {
  return (
    <p role="status" className="py-12 text-center text-sm text-slate-600">
      Loading page...
    </p>
  );
}

const CATALOG_TAB_PATHS: Record<CatalogTab, string> = {
  items: '/catalog/items',
  backlog: '/catalog/backlog',
  tags: '/catalog/tags',
  analytics: '/catalog/analytics',
};

const ACCOUNTS_TAB_PATHS: Record<AccountsRouteTab, string> = {
  accounts: '/accounts/expenses',
  chains: '/accounts/chains',
  people: '/accounts/people',
  assets: '/accounts/assets',
  refunds: '/accounts/refunds',
};

function CatalogRouteView({ tab }: { tab: CatalogTab }) {
  const location = useLocation();
  const router = useRouter();
  const search = useMemo(() => validateCatalogSearch(location.search), [location]);

  return (
    <LazyCatalogPage
      routeTab={tab}
      onRouteTabChange={(nextTab) => {
        router.navigate({ to: CATALOG_TAB_PATHS[nextTab] });
      }}
      routeSearch={search}
      onRouteSearchChange={(nextSearch) => {
        router.navigate({
          to: CATALOG_TAB_PATHS[tab],
          search: nextSearch,
          replace: true,
        });
      }}
    />
  );
}

function AccountsRouteView({ tab }: { tab: AccountsRouteTab }) {
  const location = useLocation();
  const router = useRouter();
  const search = useMemo(() => validateAccountsSearch(location.search), [location]);

  return (
    <LazyAccountsAndChainsPage
      routeTab={tab}
      onRouteTabChange={(nextTab, nextSearch) => {
        router.navigate({ to: ACCOUNTS_TAB_PATHS[nextTab], search: nextSearch });
      }}
      routeSearch={search}
      onRouteSearchChange={(nextSearch) => {
        router.navigate({
          to: ACCOUNTS_TAB_PATHS[tab],
          search: nextSearch,
          replace: true,
        });
      }}
    />
  );
}

async function loadMusicRoute() {
  const { MusicOrdersPage } = await import('./pages/MusicOrdersPage');
  function MusicRouteView() {
    const router = useRouter();
    const tab = useLocation({ select: location => location.pathname.startsWith('/music/history') ? 'history' : 'new' });
    return (
      <MusicOrdersPage
        activeSubTab={tab}
        onSubTabChange={(nextTab) => {
          router.navigate({ to: `/music/${nextTab}` });
        }}
        onNavigateToAccounts={() => {
          router.navigate({ from: '/', to: '/accounts/expenses' });
        }}
      />
    );
  }
  return createLazyRoute('/music')({ component: MusicRouteView });
}

function AlVoloRouteView() {
  const router = useRouter();
  return (
    <AlVoloPage
      onNavigate={(path) => {
        router.navigate({ from: '/', to: path });
      }}
    />
  );
}

// Code-based @tanstack/react-router route tree (no file-codegen plugin).
// Source: https://tanstack.com/router/latest/docs/framework/react/routing/code-based-routing
export function createAppRouter(history?: RouterHistory) {
  const resolvedHistory =
    history ??
    (typeof window !== 'undefined' && window.location.protocol === 'about:'
      ? createMemoryHistory({ initialEntries: ['/'] })
      : createBrowserHistory());

  const rootRoute = createRootRoute({
    component: RootLayout,
    errorComponent: RouteErrorFallback,
    pendingComponent: RoutePendingFallback,
  });

  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    beforeLoad: () => {
      throw redirect({ to: defaultLandingPath(), replace: true });
    },
  });

  const alVoloRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/al-volo',
    component: AlVoloRouteView,
  });

  const workbenchRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workbench',
    component: ReceiptWorkbenchPage,
  });

  // Don't hold the loading indicator for the router's default 500 ms once a chunk is ready.
  const workflowsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workflows',
    pendingMinMs: 0,
  }).lazy(async () => {
    const { WorkflowsPage } = await import('./pages/WorkflowsPage');
    return createLazyRoute('/workflows')({ component: WorkflowsPage });
  });

  const catalogIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog',
    beforeLoad: () => {
      throw redirect({ to: '/catalog/items', replace: true });
    },
  });

  const catalogItemsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog/items',
    validateSearch: validateCatalogSearch,
    component: () => <CatalogRouteView tab="items" />,
  });

  const catalogBacklogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog/backlog',
    validateSearch: validateCatalogSearch,
    component: () => <CatalogRouteView tab="backlog" />,
  });

  const catalogTagsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog/tags',
    validateSearch: validateCatalogSearch,
    component: () => <CatalogRouteView tab="tags" />,
  });

  const catalogAnalyticsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog/analytics',
    validateSearch: validateCatalogSearch,
    component: () => <CatalogRouteView tab="analytics" />,
  });

  const accountsIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts',
    beforeLoad: () => {
      throw redirect({ to: '/accounts/expenses', replace: true });
    },
  });

  const storesLegacyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/stores',
    beforeLoad: () => {
      throw redirect({ to: '/accounts/expenses', replace: true });
    },
  });

  const accountsExpensesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts/expenses',
    validateSearch: validateAccountsSearch,
    component: () => <AccountsRouteView tab="accounts" />,
  });

  const accountsChainsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts/chains',
    validateSearch: validateAccountsSearch,
    component: () => <AccountsRouteView tab="chains" />,
  });

  const accountsPeopleRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts/people',
    validateSearch: validateAccountsSearch,
    component: () => <AccountsRouteView tab="people" />,
  });

  const accountsAssetsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts/assets',
    validateSearch: validateAccountsSearch,
    component: () => <AccountsRouteView tab="assets" />,
  });

  const accountsRefundsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/accounts/refunds',
    validateSearch: validateAccountsSearch,
    component: () => <AccountsRouteView tab="refunds" />,
  });

  // Keep the draft owner mounted across both sub-tabs.
  const musicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/music',
    pendingMinMs: 0,
  }).lazy(loadMusicRoute);

  const musicIndexRoute = createRoute({
    getParentRoute: () => musicRoute,
    path: '/',
    beforeLoad: () => {
      throw redirect({ to: '/music/new', replace: true });
    },
  });

  const musicNewRoute = createRoute({
    getParentRoute: () => musicRoute,
    path: 'new',
  });

  const musicHistoryRoute = createRoute({
    getParentRoute: () => musicRoute,
    path: 'history',
  });

  const catchAllRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '$',
    beforeLoad: () => {
      throw redirect({ to: defaultLandingPath(), replace: true });
    },
  });

  const routeTree = rootRoute.addChildren([
    indexRoute,
    alVoloRoute,
    workbenchRoute,
    workflowsRoute,
    catalogIndexRoute,
    catalogItemsRoute,
    catalogBacklogRoute,
    catalogTagsRoute,
    catalogAnalyticsRoute,
    accountsIndexRoute,
    storesLegacyRoute,
    accountsExpensesRoute,
    accountsChainsRoute,
    accountsPeopleRoute,
    accountsAssetsRoute,
    accountsRefundsRoute,
    musicRoute.addChildren([musicIndexRoute, musicNewRoute, musicHistoryRoute]),
    catchAllRoute,
  ]);

  return createRouter({
    routeTree,
    history: resolvedHistory,
    defaultPendingMs: 0,
    defaultPendingComponent: RoutePendingFallback,
    defaultErrorComponent: RouteErrorFallback,
  });
}

export function AppRouter({ history }: { history?: RouterHistory }) {
  const routerRef = useRef<ReturnType<typeof createAppRouter> | null>(null);
  if (!routerRef.current) {
    routerRef.current = createAppRouter(history);
  }
  return <RouterProvider router={routerRef.current} />;
}

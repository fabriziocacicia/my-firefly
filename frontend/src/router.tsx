import React, { lazy, useEffect, useRef } from 'react';
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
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
import { MusicOrdersPage } from './pages/MusicOrdersPage';
import { ReceiptWorkbenchPage } from './pages/ReceiptWorkbenchPage';
import { WorkflowsPage } from './pages/WorkflowsPage';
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

function validateCatalogSearch(search: Record<string, unknown>): CatalogRouteSearch {
  const result: CatalogRouteSearch = {};
  if (typeof search.q === 'string' && search.q.trim()) {
    result.q = search.q;
  }
  if (Array.isArray(search.tagIds)) {
    const parsed = search.tagIds
      .map((item) => Number(item))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (parsed.length > 0) result.tagIds = parsed;
  } else if (typeof search.tagIds === 'string' && search.tagIds.trim()) {
    const parsed = search.tagIds
      .split(',')
      .map((item) => Number(item.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (parsed.length > 0) result.tagIds = parsed;
  }
  if (typeof search.cat === 'string' && search.cat.trim()) result.cat = search.cat;
  if (typeof search.status === 'string' && search.status.trim()) result.status = search.status;
  if (typeof search.start === 'string' && search.start.trim()) result.start = search.start;
  if (typeof search.end === 'string' && search.end.trim()) result.end = search.end;
  if (search.productId !== undefined && search.productId !== '') {
    const num = Number(search.productId);
    if (Number.isFinite(num) && num > 0) result.productId = num;
  }
  return result;
}

function validateAccountsSearch(search: Record<string, unknown>): AccountsRouteSearch {
  const result: AccountsRouteSearch = {};
  if (typeof search.q === 'string' && search.q.trim()) {
    result.q = search.q;
  }
  if (
    typeof search.filter === 'string' &&
    VALID_ACCOUNT_FILTERS.has(search.filter as AccountFilter)
  ) {
    result.filter = search.filter as AccountFilter;
  }
  return result;
}

function parseSearchParams(searchStr: string): Record<string, string> {
  const params = new URLSearchParams(searchStr.startsWith('?') ? searchStr.slice(1) : searchStr);
  const out: Record<string, string> = {};
  params.forEach((value, key) => {
    out[key] = value;
  });
  return out;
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

  const currentSection = getSectionFromPathname(location.pathname);

  const isSectionTransitioning = useRouterState({
    select: (s) => {
      const resolvedPath = s.resolvedLocation?.pathname;
      return (
        s.status === 'pending' ||
        (Boolean(resolvedPath) &&
          getSectionFromPathname(s.location.pathname) !==
            getSectionFromPathname(resolvedPath!))
      );
    },
  });

  useEffect(() => {
    if (currentSection) {
      sectionMemoryRef.current[currentSection] = {
        pathname: location.pathname,
        searchStr: location.searchStr,
      };
    }
  }, [currentSection, location.pathname, location.searchStr]);

  const activeTab: AppTab = currentSection ?? 'workbench';

  const handleTabChange = (tab: AppTab) => {
    const target = resolveSectionNavigationTarget(
      tab,
      location.pathname,
      sectionMemoryRef.current
    );
    router.navigate({
      from: '/',
      to: target.pathname as '/',
      search: (target.searchStr ? parseSearchParams(target.searchStr) : {}) as Record<
        string,
        never
      >,
    });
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
          <LazyPageBoundary key={activeTab}>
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
  const search = validateCatalogSearch(parseSearchParams(location.searchStr));

  return (
    <LazyCatalogPage
      routeTab={tab}
      onRouteTabChange={(nextTab) => {
        router.navigate({ from: '/', to: CATALOG_TAB_PATHS[nextTab] as '/catalog/items' });
      }}
      routeSearch={search}
      onRouteSearchChange={(nextSearch) => {
        router.navigate({
          from: '/',
          to: CATALOG_TAB_PATHS[tab] as '/catalog/items',
          search: nextSearch as Record<string, never>,
          replace: true,
        });
      }}
    />
  );
}

function AccountsRouteView({ tab }: { tab: AccountsRouteTab }) {
  const location = useLocation();
  const router = useRouter();
  const search = validateAccountsSearch(parseSearchParams(location.searchStr));

  return (
    <LazyAccountsAndChainsPage
      routeTab={tab}
      onRouteTabChange={(nextTab) => {
        router.navigate({ from: '/', to: ACCOUNTS_TAB_PATHS[nextTab] as '/accounts/expenses' });
      }}
      routeSearch={search}
      onRouteSearchChange={(nextSearch) => {
        router.navigate({
          from: '/',
          to: ACCOUNTS_TAB_PATHS[tab] as '/accounts/expenses',
          search: nextSearch as Record<string, never>,
          replace: true,
        });
      }}
    />
  );
}

function MusicRouteView({ tab }: { tab: 'new' | 'history' }) {
  const router = useRouter();
  return (
    <MusicOrdersPage
      activeSubTab={tab}
      onSubTabChange={(nextTab) => {
        router.navigate({
          from: '/',
          to: (nextTab === 'new' ? '/music/new' : '/music/history') as '/music/new',
        });
      }}
      onNavigateToAccounts={() => {
        router.navigate({ from: '/', to: '/accounts/expenses' });
      }}
    />
  );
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

  const workflowsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/workflows',
    component: WorkflowsPage,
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

  const musicIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/music',
    beforeLoad: () => {
      throw redirect({ to: '/music/new', replace: true });
    },
  });

  const musicNewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/music/new',
    component: () => <MusicRouteView tab="new" />,
  });

  const musicHistoryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/music/history',
    component: () => <MusicRouteView tab="history" />,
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
    musicIndexRoute,
    musicNewRoute,
    musicHistoryRoute,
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

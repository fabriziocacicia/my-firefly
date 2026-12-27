import React, { Suspense } from 'react';

export function PageErrorFallback() {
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

export function PagePendingFallback() {
  return (
    <p role="status" className="py-12 text-center text-sm text-slate-600">
      Loading page...
    </p>
  );
}

/** Shows a loading status while a lazy page loads, and a reload prompt if it fails to load or render. */
export class LazyPageBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <PageErrorFallback />;
    }

    return (
      <Suspense fallback={<PagePendingFallback />}>
        {this.props.children}
      </Suspense>
    );
  }
}

import { afterEach, expect, it, mock, spyOn } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import * as storage from 'idb-keyval';
import App from './App';
import * as syncJobs from './hooks/useFireflySyncJobs';

afterEach(() => {
  mock.restore();
  window.localStorage.removeItem('firefly_receipt_draft');
  window.localStorage.removeItem('firefly_receipt_attachment_version');
});

function mockApi() {
  spyOn(globalThis, 'fetch').mockImplementation(async input => {
    switch (String(input).split('?')[0]) {
      case '/api/v1/environment':
        return Response.json({ app_env: 'prod', firefly_writes_enabled: true });
      case '/api/v1/firefly/status':
        return Response.json({ connected: true, version: '6.1.0' });
      case '/api/v1/firefly-sync/status':
        return Response.json({ unassociated_count: 0 });
      case '/api/v1/receipts/':
      case '/api/v1/products/':
      case '/api/v1/prices/summary':
      case '/api/v1/tags/':
      case '/api/v1/tags/implications':
      case '/api/v1/firefly-sync/jobs':
      case '/api/v1/categories':
      case '/api/v1/firefly/asset-accounts':
      case '/api/v1/firefly/expense-accounts':
      case '/api/v1/firefly/revenue-accounts':
      case '/api/v1/firefly/liability-accounts':
      case '/api/v1/companies/':
      case '/api/v1/people':
      case '/api/v1/accounts/refund-mappings':
        return Response.json([]);
      default:
        throw new Error(`Unexpected request: ${input}`);
    }
  });
}

it('shows loading feedback on first visits and keeps the receipt draft across pages', async () => {
  spyOn(storage, 'get').mockResolvedValue(undefined);
  mockApi();

  render(<App />);
  const main = within(screen.getByRole('main'));
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  await main.findByText('No receipts persisted yet.');
  fireEvent.change(main.getByPlaceholderText('Optional slip note...'), { target: { value: 'Lunch' } });

  fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
  expect(main.getByRole('status').textContent).toContain('Loading');
  await main.findByText(/No items match yet/);

  fireEvent.click(nav.getByRole('button', { name: /Accounts & Chains/ }));
  expect(main.getByRole('status').textContent).toContain('Loading');
  await main.findByText('No accounts match the current search or filter.');

  fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
  await main.findByText('No receipts persisted yet.');
  expect(main.getByDisplayValue('Lunch')).toBeTruthy();
});

it('clears a failed page boundary when switching to another tab', async () => {
  spyOn(console, 'error').mockImplementation(() => {});
  spyOn(storage, 'get').mockResolvedValue(undefined);
  mockApi();
  // Only CatalogPage calls useFireflySyncJobs while rendering, so this makes Products & Prices throw without breaking the Workbench or AppShell.
  spyOn(syncJobs, 'useFireflySyncJobs').mockImplementation(() => {
    throw new Error('boom');
  });

  render(<App />);
  const main = within(screen.getByRole('main'));
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  await main.findByText('No receipts persisted yet.');

  fireEvent.click(nav.getByRole('button', { name: /Products & Prices/ }));
  await main.findByText(/Something went wrong on this page/);

  fireEvent.click(nav.getByRole('button', { name: /Receipt Workbench/ }));
  await main.findByText('No receipts persisted yet.');
  expect(main.queryByText(/Something went wrong on this page/)).toBeNull();
});

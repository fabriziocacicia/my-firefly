import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import type { SharedSubscription } from '../types';
import { AppQueryProvider, createTestQueryClient } from '../lib/queryClient';
import { WorkflowsPage } from './WorkflowsPage';

afterEach(() => {
  cleanup();
  const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
  if (maybeSpy.mockRestore) {
    maybeSpy.mockRestore();
  }
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const configuredSpotify: SharedSubscription = {
  id: 1,
  slug: 'spotify',
  display_name: 'Spotify',
  title_template: 'Abbonamento Spotify {month} {year}',
  default_month_offset: 0,
  supports_mixed_credit: false,
  currency_code: 'EUR',
  total_amount_cents: 2099,
  self_weight: 1,
  default_rounding_target_person_id: null,
  personal_expense_account_id: 500,
  personal_expense_account_name: 'Spotify',
  bill_id: null,
  bill_name: null,
  credit_asset_account_id: null,
  credit_asset_account_name: null,
  live_credit_balance_cents: null,
  last_fallback_asset_account_id: 1,
  last_fallback_asset_account_name: 'Bank',
  personal_category_name: null,
  member_category_name: null,
  personal_tags: [],
  member_tags: [],
  is_configured: true,
  missing_config_reasons: [],
  firefly_enriched: true,
  max_participants: 6,
  members: [],
  created_at: '2026-12-15T10:00:00Z',
  updated_at: '2026-12-15T10:00:00Z',
};

describe('WorkflowsPage', () => {
  it('renders only SharedSubscriptionsSection without the legacy meal-voucher splitter', async () => {
    const calls: string[] = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      calls.push(url);
      if (url === '/api/v1/firefly/asset-accounts') return jsonResponse([]);
      if (url === '/api/v1/shared-subscriptions') return jsonResponse([]);
      if (url === '/api/v1/people') return jsonResponse([]);
      if (url === '/api/v1/firefly/bills') return jsonResponse([]);
      if (url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (url === '/api/v1/firefly/tags') return jsonResponse([]);
      return jsonResponse({ detail: `Unhandled ${url}` }, 404);
    });

    render(
      <AppQueryProvider client={createTestQueryClient()} disablePersistence>
        <WorkflowsPage />
      </AppQueryProvider>
    );

    expect(
      await screen.findByRole('heading', { name: 'Shared Subscriptions' })
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: /Buoni Pasto/i })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Create Both Transactions in Firefly/i })
    ).toBeNull();
    expect(
      screen.queryByPlaceholderText('Search store / expense account...')
    ).toBeNull();
    expect(calls.some((url) => url.includes('meal-voucher-split'))).toBe(false);
  });

  it('passes asset-accounts load errors down to SharedSubscriptionsSection', async () => {
    spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url === '/api/v1/firefly/asset-accounts') {
        return jsonResponse({ detail: 'Asset accounts unavailable' }, 503);
      }
      if (url === '/api/v1/shared-subscriptions') return jsonResponse([configuredSpotify]);
      if (url === '/api/v1/people') return jsonResponse([]);
      if (url === '/api/v1/firefly/bills') return jsonResponse([]);
      if (url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (url === '/api/v1/shared-subscriptions/spotify/preview') {
        return jsonResponse({
          description: 'Abbonamento Spotify Dicembre 2026',
          charge_timestamp: '2026-12-30T10:00:00',
          total_amount_cents: 2099,
          credit_amount_cents: 0,
          card_amount_cents: 2099,
          unit_ceil_cents: 2099,
          remainder_cents: 0,
          active_rounding_target_person_id: null,
          shares: [],
          planned_transactions: [],
          warnings: [],
          duplicate_matches: [],
          requires_duplicate_confirmation: false,
        });
      }
      return jsonResponse({ detail: `Unhandled ${url}` }, 404);
    });

    render(
      <AppQueryProvider client={createTestQueryClient()} disablePersistence>
        <WorkflowsPage />
      </AppQueryProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Log Spotify Payment' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(/Asset accounts unavailable/)).toBeTruthy();
  });
});

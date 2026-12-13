import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FireflyExpenseAccount } from '../../types';
import { AccountClassificationModal } from './AccountClassificationModal';
import { ExpenseAccountsTab } from './ExpenseAccountsTab';
import {
  getMusicStoreProviderLabel,
  MUSIC_STORE_PROVIDER_OPTIONS,
  normalizeRole,
  ROLE_META,
  ROLE_ORDER,
} from './roleUtils';

const beatportUnclassified: FireflyExpenseAccount = {
  id: 6291814,
  name: 'Beatport',
  active: true,
  role: 'unclassified',
};

const traxsourceClassified: FireflyExpenseAccount = {
  id: 6291812,
  name: 'Traxsource',
  active: true,
  role: 'music_store',
  music_store_provider: 'traxsource',
};

afterEach(() => {
  cleanup();
  if ((globalThis.fetch as unknown as { mockRestore?: () => void }).mockRestore) {
    (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
  }
});

describe('music_store role metadata & utilities', () => {
  it('registers music_store role and all 4 provider options', () => {
    expect(normalizeRole('music_store')).toBe('music_store');
    expect(ROLE_ORDER).toContain('music_store');
    expect(ROLE_META.music_store.label).toBe('Music Store');
    expect(MUSIC_STORE_PROVIDER_OPTIONS.map((p) => p.value)).toEqual([
      'beatport',
      'traxsource',
      'qobuz',
      'bandcamp',
    ]);
    expect(getMusicStoreProviderLabel('beatport')).toBe('Beatport');
    expect(getMusicStoreProviderLabel('traxsource')).toBe('Traxsource');
    expect(getMusicStoreProviderLabel('qobuz')).toBe('Qobuz');
    expect(getMusicStoreProviderLabel('bandcamp')).toBe('Bandcamp');
    expect(getMusicStoreProviderLabel(null)).toBeNull();
  });
});

describe('AccountClassificationModal for Music Store', () => {
  it('requires choosing a music store provider before saving and persists normalized payload', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ firefly_account_id: 6291814, role: 'music_store', music_store_provider: 'beatport' })
    );
    const onSaved = async () => {};
    let closed = false;

    render(
      <AccountClassificationModal
        account={beatportUnclassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        onClose={() => {
          closed = true;
        }}
        onSaved={onSaved}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /music store/i }));
    const providerSelect = screen.getByLabelText(/music store provider/i) as HTMLSelectElement;
    expect(providerSelect.value).toBe('');

    // Submitting without provider shows validation error and makes zero network requests
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));
    expect(await screen.findByText(/please select a music store provider/i)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Selecting Beatport and saving calls PUT /accounts/6291814/metadata
    fireEvent.change(providerSelect, { target: { value: 'beatport' } });
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/accounts/6291814/metadata');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({
      role: 'music_store',
      company_id: null,
      category: null,
      business_types: [],
      music_store_provider: 'beatport',
    });
    expect(closed).toBe(true);
  });

  it('pre-selects saved provider and clears music_store_provider when switching away', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ firefly_account_id: 6291812, role: 'unclassified', music_store_provider: null })
    );

    render(
      <AccountClassificationModal
        account={traxsourceClassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    const providerSelect = screen.getByLabelText(/music store provider/i) as HTMLSelectElement;
    expect(providerSelect.value).toBe('traxsource');

    fireEvent.click(screen.getByRole('button', { name: /unclassified/i }));
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      role: 'unclassified',
      company_id: null,
      category: null,
      business_types: [],
      music_store_provider: null,
    });
  });
});

describe('ExpenseAccountsTab Music Stores filter and badges', () => {
  it('shows Music Stores filter chip, matches provider search, and renders provider badges', () => {
    let currentFilter: 'all' | 'music_store' = 'all';
    const accounts: FireflyExpenseAccount[] = [
      { id: 1, name: 'Conad', active: true, role: 'local_business', effective_business_types: ['Supermarket'] },
      { id: 6291814, name: 'My Vinyl Shop', active: true, role: 'music_store', music_store_provider: 'beatport' },
    ];

    const { rerender } = render(
      <ExpenseAccountsTab
        accounts={accounts}
        loading={false}
        search=""
        filter={currentFilter}
        onSearchChange={() => {}}
        onFilterChange={(f) => {
          currentFilter = f as 'all' | 'music_store';
        }}
        onEditAccount={() => {}}
      />
    );

    const musicChip = screen.getByRole('button', { name: /music stores \(1\)/i });
    expect(musicChip).toBeTruthy();
    expect(screen.getByText('Beatport')).toBeTruthy();

    fireEvent.click(musicChip);
    expect(currentFilter).toBe('music_store');

    rerender(
      <ExpenseAccountsTab
        accounts={accounts}
        loading={false}
        search="beatport"
        filter="music_store"
        onSearchChange={() => {}}
        onFilterChange={() => {}}
        onEditAccount={() => {}}
      />
    );

    expect(screen.getByText('My Vinyl Shop')).toBeTruthy();
    expect(screen.queryByText('Conad')).toBeNull();

    // Switch to Table View and verify Provider column
    fireEvent.click(screen.getByRole('button', { name: /table view/i }));
    expect(screen.getByText('Provider')).toBeTruthy();
    expect(screen.getByText('Beatport')).toBeTruthy();
  });
});

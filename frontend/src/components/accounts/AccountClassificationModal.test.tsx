import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FireflyExpenseAccount, Person } from '../../types';
import { AccountClassificationModal } from './AccountClassificationModal';
import { ExpenseAccountsTab } from './ExpenseAccountsTab';
import {
  getMusicStoreProviderLabel,
  inferMusicStoreProviderFromName,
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

const genericUnclassified: FireflyExpenseAccount = {
  id: 9001,
  name: 'My Digital Vinyl',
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

const getProviderSelect = () =>
  screen.getByRole('combobox', { name: /music store provider/i });

const openProviderOptions = () => {
  fireEvent.click(getProviderSelect());
  return screen.getByRole('listbox', { name: 'Music store providers' });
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
    expect(inferMusicStoreProviderFromName('Beatport LLC')).toBe('beatport');
    expect(inferMusicStoreProviderFromName('Traxsource')).toBe('traxsource');
    expect(inferMusicStoreProviderFromName('Qobuz Store')).toBe('qobuz');
    expect(inferMusicStoreProviderFromName('Bandcamp')).toBe('bandcamp');
    expect(inferMusicStoreProviderFromName('My Local Shop')).toBeNull();
  });
});

describe('AccountClassificationModal for Music Store', () => {
  it('requires choosing a music store provider for generic names and persists normalized payload', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ firefly_account_id: 9001, role: 'music_store', music_store_provider: 'beatport' })
    );
    const onSaved = async () => {};
    let closed = false;

    render(
      <AccountClassificationModal
        account={genericUnclassified}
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
    expect(getProviderSelect().textContent).toContain('Select store provider...');

    // Submitting without provider shows validation error and makes zero network requests
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));
    expect(await screen.findByText(/please select a music store provider/i)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Selecting Beatport and saving calls PUT /accounts/9001/metadata
    fireEvent.mouseDown(within(openProviderOptions()).getByRole('option', { name: 'Beatport' }));
    expect(getProviderSelect().textContent).toContain('Beatport');
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/accounts/9001/metadata');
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

  it('auto-preselects provider from account name when free, disables taken providers, and blocks when all 4 are taken', async () => {
    // 1. Account named Beatport when beatport is free -> auto-preselected
    const { unmount } = render(
      <AccountClassificationModal
        account={beatportUnclassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        assignedMusicProviders={{
          traxsource: { accountId: 6291812, accountName: 'Traxsource' },
        }}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /music store/i }));
    expect(getProviderSelect().textContent).toContain('Beatport');
    const traxOption = within(openProviderOptions()).getByRole('option', {
      name: /traxsource.*already assigned to traxsource/i,
    });
    expect(traxOption.getAttribute('aria-disabled')).toBe('true');
    fireEvent.mouseDown(traxOption);
    expect(getProviderSelect().textContent).toContain('Beatport');
    unmount();

    // 2. Account named Beatport when beatport is already assigned elsewhere -> NOT auto-selected & disabled
    const { unmount: unmount2 } = render(
      <AccountClassificationModal
        account={beatportUnclassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        assignedMusicProviders={{
          beatport: { accountId: 1111, accountName: 'Beatport Old' },
        }}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /music store/i }));
    expect(getProviderSelect().textContent).toContain('Select store provider...');
    const bpOption = within(openProviderOptions()).getByRole('option', {
      name: /beatport.*already assigned to beatport old/i,
    });
    expect(bpOption.getAttribute('aria-disabled')).toBe('true');
    unmount2();

    // 3. All 4 providers assigned elsewhere -> warning shown and Save disabled
    render(
      <AccountClassificationModal
        account={genericUnclassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        assignedMusicProviders={{
          beatport: { accountId: 1, accountName: 'Beatport' },
          traxsource: { accountId: 2, accountName: 'Traxsource' },
          qobuz: { accountId: 3, accountName: 'Qobuz' },
          bandcamp: { accountId: 4, accountName: 'Bandcamp' },
        }}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /music store/i }));
    expect(
      await screen.findByText(/all 4 supported music store providers are already assigned/i)
    ).toBeTruthy();
    const saveBtn = screen.getByRole('button', { name: /save classification/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it('closes an open provider dropdown on Escape before closing the modal', () => {
    let closeCount = 0;
    render(
      <AccountClassificationModal
        account={genericUnclassified}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        onClose={() => {
          closeCount += 1;
        }}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /music store/i }));
    openProviderOptions();
    fireEvent.keyDown(getProviderSelect(), { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Music store providers' })).toBeNull();
    expect(closeCount).toBe(0);

    fireEvent.keyDown(getProviderSelect(), { key: 'Escape' });
    expect(closeCount).toBe(1);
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

    expect(getProviderSelect().textContent).toContain('Traxsource');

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

describe('AccountClassificationModal Person linking & badges', () => {
  const samplePeople: Person[] = [
    {
      id: 1,
      display_name: 'Martina Puccio',
      notes: null,
      created_at: '2026-12-14T10:00:00Z',
      updated_at: '2026-12-14T10:00:00Z',
      firefly_enriched: true,
      accounts: [
        {
          firefly_account_id: 6291689,
          account_type: 'liability',
          currency_code: 'EUR',
          account_name: 'IOU Martina Puccio',
          active: true,
          current_balance: '-2.58',
          created_at: '2026-12-14T10:00:00Z',
        },
      ],
    },
    {
      id: 2,
      display_name: 'Alberto Cacicia',
      notes: null,
      created_at: '2026-12-14T10:00:00Z',
      updated_at: '2026-12-14T10:00:00Z',
      firefly_enriched: true,
      accounts: [
        {
          firefly_account_id: 888,
          account_type: 'expense',
          currency_code: 'EUR',
          account_name: 'Alberto EUR',
          active: true,
          current_balance: null,
          created_at: '2026-12-14T10:00:00Z',
        },
      ],
    },
  ];

  it('creates a new Person atomically with expense account when name is new', async () => {
    const calls: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(url), method, body });
      if (String(url) === '/api/v1/people' && method === 'POST') {
        return Response.json(
          {
            id: 42,
            display_name: body.display_name,
            notes: null,
            created_at: '2026-12-14T10:00:00Z',
            updated_at: '2026-12-14T10:00:00Z',
            firefly_enriched: true,
            accounts: body.accounts ?? [],
          },
          { status: 201 }
        );
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    const account: FireflyExpenseAccount = {
      id: 102,
      name: 'Enrico Casella',
      active: true,
      currency_code: 'EUR',
      role: 'unclassified',
    };

    render(
      <AccountClassificationModal
        account={account}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        people={samplePeople}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^person/i }));
    const combobox = screen.getByRole('combobox', { name: /linked person/i }) as HTMLInputElement;
    expect(combobox.value).toBe('Enrico Casella');

    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));
    await waitFor(() => expect(calls.length).toBe(1));

    expect(calls).toEqual([
      {
        url: '/api/v1/people',
        method: 'POST',
        body: {
          display_name: 'Enrico Casella',
          accounts: [{ firefly_account_id: 102, account_type: 'expense' }],
        },
      },
    ]);
  });

  it('keeps selection unlinked on name match when currency slot is taken and handles Escape/Tab/role switch', async () => {
    const calls: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(url), method, body });
      return Response.json({ firefly_account_id: 901, role: body.role });
    });

    // Account name collides with Alberto Cacicia who already has an EUR expense account (#888)
    const collidingAccount: FireflyExpenseAccount = {
      id: 901,
      name: '  alberto   cacicia ',
      active: true,
      currency_code: 'EUR',
      role: 'unclassified',
    };
    let closeCount = 0;
    const { unmount } = render(
      <AccountClassificationModal
        account={collidingAccount}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        people={samplePeople}
        onClose={() => {
          closeCount += 1;
        }}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^person/i }));
    const combobox = screen.getByRole('combobox', { name: /linked person/i }) as HTMLInputElement;
    // Must stay unlinked rather than prefilling isNew=true (which would 409)
    expect(combobox.value).toBe('');

    // Typing then Escape while open must close only the combobox listbox, not the modal
    fireEvent.focus(combobox);
    fireEvent.change(combobox, { target: { value: 'Temp Draft' } });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(combobox, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(closeCount).toBe(0);
    expect(combobox.value).toBe('');

    // Typing then Tab resets uncommitted text back to selectedName
    fireEvent.focus(combobox);
    fireEvent.change(combobox, { target: { value: 'Uncommitted' } });
    fireEvent.keyDown(combobox, { key: 'Tab' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(combobox.value).toBe('');

    unmount();

    // Switching role away from person sends PUT metadata with new role
    const linkedPersonAccount: FireflyExpenseAccount = {
      id: 901,
      name: 'Martina Expense',
      active: true,
      currency_code: 'EUR',
      role: 'person',
      person_id: 1,
      person_name: 'Martina Puccio',
    };
    render(
      <AccountClassificationModal
        account={linkedPersonAccount}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        people={samplePeople}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^unclassified/i }));
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      url: '/api/v1/accounts/901/metadata',
      method: 'PUT',
      body: {
        role: 'unclassified',
        company_id: null,
        category: null,
        business_types: [],
        music_store_provider: null,
      },
    });
  });

  it('selects an existing Person, blocks taken currency slots, and supports unlinking', async () => {
    const calls: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: String(url), method, body });
      return Response.json({ firefly_account_id: 102, role: 'person', person_id: body.person_id });
    });

    const unclassifiedAccount: FireflyExpenseAccount = {
      id: 102,
      name: 'Some Peer',
      active: true,
      currency_code: 'EUR',
      role: 'unclassified',
    };

    const { unmount } = render(
      <AccountClassificationModal
        account={unclassifiedAccount}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        people={samplePeople}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^person/i }));
    const combobox = screen.getByRole('combobox', { name: /linked person/i });
    fireEvent.focus(combobox);
    fireEvent.change(combobox, { target: { value: '' } });

    // Alberto already has an EUR expense account -> option disabled
    const albertoOpt = screen.getByRole('option', { name: /Alberto Cacicia/i });
    expect(albertoOpt.getAttribute('aria-disabled')).toBe('true');

    // Martina Puccio has no expense account -> selectable
    fireEvent.mouseDown(screen.getByRole('option', { name: /Martina Puccio/i }));
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));

    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      url: '/api/v1/accounts/102/metadata',
      method: 'PUT',
      body: {
        role: 'person',
        company_id: null,
        category: null,
        business_types: [],
        music_store_provider: null,
        person_id: 1,
      },
    });

    unmount();

    // Unlink an already-linked Person account by picking "(Unlinked person)"
    const linkedAccount: FireflyExpenseAccount = {
      id: 888,
      name: 'Alberto EUR',
      active: true,
      currency_code: 'EUR',
      role: 'person',
      person_id: 2,
      person_name: 'Alberto Cacicia',
    };
    render(
      <AccountClassificationModal
        account={linkedAccount}
        companies={[]}
        categories={[]}
        allAvailableBusinessTypes={[]}
        people={samplePeople}
        onClose={() => {}}
        onSaved={async () => {}}
      />
    );

    const linkedCombobox = screen.getByRole('combobox', { name: /linked person/i });
    fireEvent.focus(linkedCombobox);
    fireEvent.mouseDown(screen.getByRole('option', { name: /\(Unlinked person\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /save classification/i }));

    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls[1].body?.person_id).toBeNull();
  });

  it('renders linked person_name and unlinked badges in Grid and Table views', () => {
    const accounts: FireflyExpenseAccount[] = [
      {
        id: 101,
        name: 'Martina Expense',
        active: true,
        role: 'person',
        person_id: 1,
        person_name: 'Martina Puccio',
      },
      {
        id: 109,
        name: 'Legacy Peer',
        active: true,
        role: 'person',
        person_id: null,
        person_name: null,
      },
    ];

    render(
      <ExpenseAccountsTab
        accounts={accounts}
        loading={false}
        search=""
        filter="person"
        onSearchChange={() => {}}
        onFilterChange={() => {}}
        onEditAccount={() => {}}
      />
    );

    expect(screen.getByText('Martina Puccio')).toBeTruthy();
    expect(screen.getByText('Unlinked')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /table view/i }));
    expect(screen.getByText('Linked Person')).toBeTruthy();
    expect(screen.getByText('Martina Puccio')).toBeTruthy();
    expect(screen.getByText('Unlinked')).toBeTruthy();
  });
});

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  FireflyExpenseAccount,
  FireflyLiabilityAccount,
  FireflyRevenueAccount,
  Person,
  PersonSuggestion,
} from '../../types';
import { PeopleTab } from './PeopleTab';

const openLiabilityOptions = (dialog: HTMLElement) => {
  fireEvent.focus(within(dialog).getByRole('combobox', { name: 'Choose IOU Liability Accounts' }));
  return screen.getByRole('listbox', { name: 'IOU Liability Accounts candidates' });
};

afterEach(() => {
  cleanup();
  if ((globalThis.fetch as unknown as { mockRestore?: () => void }).mockRestore) {
    (globalThis.fetch as ReturnType<typeof spyOn>).mockRestore();
  }
});

const expenseAccounts: FireflyExpenseAccount[] = [
  { id: 101, name: 'Martina Puccio', active: true, currency_code: 'EUR', role: 'person', person_id: 1, person_name: 'Martina Puccio' },
  { id: 102, name: 'Enrico Casella', active: true, currency_code: 'EUR', role: 'unclassified' },
  { id: 103, name: 'Inactive Friend', active: false, currency_code: 'EUR', role: 'unclassified' },
];

const liabilityAccounts: FireflyLiabilityAccount[] = [
  { id: 6291689, name: 'IOU Martina Puccio', active: true, currency_code: 'EUR', liability_type: 'debt', current_balance: '-2.58', person_id: 1, person_name: 'Martina Puccio' },
  { id: 6291662, name: 'IOU Enrico Casella', active: true, currency_code: 'EUR', liability_type: 'debt', current_balance: '0.00' },
  { id: 6291663, name: 'IOU Enrico Casella USD', active: true, currency_code: 'USD', liability_type: 'debt', current_balance: '12.50' },
  { id: 6291695, name: 'IOU Davide Lauricella', active: true, currency_code: 'EUR', liability_type: 'debt', current_balance: '-11.20' },
  { id: 6291688, name: 'Refunds Amazon', active: true, currency_code: 'EUR', liability_type: 'debt', current_balance: '276.83' },
  { id: 6291575, name: 'Revolut Loan', active: true, currency_code: 'EUR', liability_type: 'loan', current_balance: '-6106.02' },
];

const revenueAccounts: FireflyRevenueAccount[] = [
  { id: 6291692, name: 'Margins Martina Puccio', active: true, currency_code: 'EUR', person_id: 1, person_name: 'Martina Puccio' },
  { id: 6291777, name: 'Margins Enrico Casella', active: true, currency_code: 'EUR' },
];

const samplePeople: Person[] = [
  {
    id: 1,
    display_name: 'Martina Puccio',
    notes: 'iCloud+',
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:00:00Z',
    firefly_enriched: true,
    accounts: [
      {
        firefly_account_id: 101,
        account_type: 'expense',
        currency_code: 'EUR',
        account_name: 'Martina Puccio',
        active: true,
        current_balance: null,
        created_at: '2026-12-14T10:00:00Z',
      },
      {
        firefly_account_id: 6291689,
        account_type: 'liability',
        currency_code: 'EUR',
        account_name: 'IOU Martina Puccio',
        active: true,
        current_balance: '-2.58',
        created_at: '2026-12-14T10:00:00Z',
      },
      {
        firefly_account_id: 6291692,
        account_type: 'revenue',
        currency_code: 'EUR',
        account_name: 'Margins Martina Puccio',
        active: true,
        current_balance: null,
        created_at: '2026-12-14T10:00:00Z',
      },
    ],
  },
  {
    id: 2,
    display_name: 'Enrico Casella',
    notes: null,
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:00:00Z',
    firefly_enriched: false,
    accounts: [
      {
        firefly_account_id: 6291663,
        account_type: 'liability',
        currency_code: 'USD',
        account_name: null,
        active: null,
        current_balance: null,
        created_at: '2026-12-14T10:00:00Z',
      },
    ],
  },
];

describe('PeopleTab, PersonFormModal & SmartSuggestPeopleModal', () => {
  it('renders grouped account badges, offline warning banner, and filters by search', () => {
    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {}}
      />
    );

    expect(screen.getByText('Martina Puccio', { selector: 'h3' })).toBeTruthy();
    expect(screen.getByText('Enrico Casella', { selector: 'h3' })).toBeTruthy();
    expect(screen.getByText('IOU Martina Puccio')).toBeTruthy();
    expect(screen.getByText('-2.58')).toBeTruthy();
    expect(screen.getByText('Margins Martina Puccio')).toBeTruthy();
    expect(screen.getByText('Account #6291663')).toBeTruthy();
    expect(screen.getByText('Unresolved')).toBeTruthy();
    expect(screen.getByText(/Firefly III could not be reached/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search people'), { target: { value: 'USD' } });
    expect(screen.queryByText('Martina Puccio', { selector: 'h3' })).toBeNull();
    expect(screen.getByText('Enrico Casella', { selector: 'h3' })).toBeTruthy();
  });

  it('enforces multi-currency slot rules and submits atomic person creation', async () => {
    const requests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url: String(url), method, body });
      return Response.json(
        {
          id: 99,
          display_name: body.display_name,
          notes: body.notes ?? null,
          created_at: '2026-12-14T10:00:00Z',
          updated_at: '2026-12-14T10:00:00Z',
          firefly_enriched: true,
          accounts: [],
        },
        { status: 201 }
      );
    });

    let changedCount = 0;
    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {
          changedCount += 1;
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /New Person/i }));
    const dialog = screen.getByRole('dialog', { name: /New Person/i });

    let liabilityOptions = openLiabilityOptions(dialog);
    // Refund-mapped and loan liabilities must not be offered
    expect(within(liabilityOptions).queryByText(/Refunds Amazon/)).toBeNull();
    expect(within(liabilityOptions).queryByText(/Revolut Loan/)).toBeNull();
    // Already owned by Martina -> not offered
    expect(within(liabilityOptions).queryByText(/IOU Martina Puccio/)).toBeNull();

    // Link EUR liability (IOU Enrico Casella #6291662)
    fireEvent.mouseDown(
      within(liabilityOptions).getByRole('option', { name: 'IOU Enrico Casella (EUR)' })
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link IOU Liability Accounts' }));

    // Another EUR liability (IOU Davide Lauricella) must now be disabled while USD stays enabled
    liabilityOptions = openLiabilityOptions(dialog);
    const davideOpt = within(liabilityOptions).getByRole('option', {
      name: /IOU Davide Lauricella \(EUR\)\s*EUR slot assigned/,
    });
    expect(davideOpt.getAttribute('aria-disabled')).toBe('true');

    const usdOpt = within(liabilityOptions).getByRole('option', {
      name: 'IOU Enrico Casella USD (USD)',
    });
    expect(usdOpt.getAttribute('aria-disabled')).toBeNull();

    fireEvent.mouseDown(usdOpt);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link IOU Liability Accounts' }));

    fireEvent.change(within(dialog).getByLabelText('Display Name *'), {
      target: { value: 'Enrico Casella' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Person' }));

    await waitFor(() => expect(changedCount).toBe(1));
    expect(requests).toEqual([
      {
        url: '/api/v1/people',
        method: 'POST',
        body: {
          display_name: 'Enrico Casella',
          notes: null,
          accounts: [
            { firefly_account_id: 6291662, account_type: 'liability' },
            { firefly_account_id: 6291663, account_type: 'liability' },
          ],
        },
      },
    ]);
  });

  it('links and unlinks accounts in edit mode and confirms local-only deletion', async () => {
    const requests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url: String(url), method, body });
      if (method === 'POST' && String(url) === '/api/v1/people/1/accounts') {
        return Response.json(
          {
            ...samplePeople[0],
            accounts: [
              ...samplePeople[0].accounts,
              {
                firefly_account_id: 6291663,
                account_type: 'liability',
                currency_code: 'USD',
                account_name: 'IOU Enrico Casella USD',
                active: true,
                current_balance: '12.50',
                created_at: '2026-12-14T10:00:00Z',
              },
            ],
          },
          { status: 201 }
        );
      }
      if (method === 'PATCH' && String(url) === '/api/v1/people/1') {
        return Response.json({ ...samplePeople[0], display_name: body.display_name });
      }
      if (method === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    let changedCount = 0;
    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {
          changedCount += 1;
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit Martina Puccio' }));
    const editDialog = screen.getByRole('dialog', { name: /Edit Person: Martina Puccio/i });

    // Unlink existing Expense account #101
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Unlink Martina Puccio' }));
    await waitFor(() => expect(changedCount).toBe(1));

    // Link USD liability #6291663
    fireEvent.mouseDown(
      within(openLiabilityOptions(editDialog)).getByRole('option', {
        name: 'IOU Enrico Casella USD (USD)',
      })
    );
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Link IOU Liability Accounts' }));
    await waitFor(() => expect(changedCount).toBe(2));

    fireEvent.click(within(editDialog).getByRole('button', { name: 'Cancel' }));

    // Edit-mode PATCH submission (display_name + notes)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Martina Puccio' }));
    const editPatchDialog = screen.getByRole('dialog', { name: /Edit Person: Martina Puccio/i });
    fireEvent.change(within(editPatchDialog).getByLabelText('Display Name *'), {
      target: { value: 'Martina P.' },
    });
    fireEvent.click(within(editPatchDialog).getByRole('button', { name: 'Update Person' }));
    await waitFor(() => expect(changedCount).toBe(3));

    // Delete Martina Puccio
    fireEvent.click(screen.getByRole('button', { name: 'Delete Martina Puccio' }));
    const deleteDialog = screen.getByRole('dialog', { name: /Delete "Martina Puccio"\?/i });
    expect(within(deleteDialog).getByText(/Firefly III accounts or transactions are never deleted/i)).toBeTruthy();
    fireEvent.click(within(deleteDialog).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(changedCount).toBe(4));

    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ['DELETE', '/api/v1/people/1/accounts/101'],
      ['POST', '/api/v1/people/1/accounts'],
      ['PATCH', '/api/v1/people/1'],
      ['DELETE', '/api/v1/people/1'],
    ]);
  });

  it('dismisses the delete dialog via backdrop or Escape, but not while deleting', async () => {
    let resolveDelete: (() => void) | undefined;
    spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveDelete = () => resolve(new Response(null, { status: 204 }));
        })
    );
    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {}}
      />
    );
    const deleteTrigger = screen.getByRole('button', { name: 'Delete Martina Puccio' });
    const deleteDialogName = /Delete "Martina Puccio"\?/i;

    deleteTrigger.focus();
    fireEvent.click(deleteTrigger);
    let backdrop = screen.getByRole('dialog', { name: deleteDialogName });
    expect(document.activeElement).toBe(within(backdrop).getByRole('button', { name: 'Cancel' }));
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole('dialog', { name: deleteDialogName })).toBeNull();
    expect(document.activeElement).toBe(deleteTrigger);

    fireEvent.click(deleteTrigger);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: deleteDialogName })).toBeNull();

    fireEvent.click(deleteTrigger);
    backdrop = screen.getByRole('dialog', { name: deleteDialogName });
    fireEvent.click(within(backdrop).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(resolveDelete).toBeDefined());
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerDown(backdrop);
    fireEvent.pointerUp(backdrop);
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog', { name: deleteDialogName })).toBeTruthy();

    await act(async () => {
      resolveDelete?.();
    });
    expect(screen.queryByRole('dialog', { name: deleteDialogName })).toBeNull();
  });

  it('surfaces errors in PersonFormModal and SmartSuggest retry flow', async () => {
    let suggestAttempt = 0;
    spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url) === '/api/v1/people') {
        return Response.json({ detail: "Person 'Martina Puccio' already exists" }, { status: 409 });
      }
      if (String(url) === '/api/v1/people/suggestions') {
        suggestAttempt += 1;
        if (suggestAttempt === 1) {
          return Response.json({ detail: 'Firefly offline' }, { status: 502 });
        }
        return Response.json([]);
      }
      throw new Error(`Unexpected ${url}`);
    });

    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {}}
      />
    );

    // 409 conflict error shown in PersonFormModal
    fireEvent.click(screen.getByRole('button', { name: /New Person/i }));
    const formDialog = screen.getByRole('dialog', { name: /New Person/i });
    fireEvent.change(within(formDialog).getByLabelText('Display Name *'), {
      target: { value: 'Martina Puccio' },
    });
    fireEvent.click(within(formDialog).getByRole('button', { name: 'Create Person' }));
    await within(formDialog).findByText(/already exists/i);
    fireEvent.click(within(formDialog).getByRole('button', { name: 'Cancel' }));

    // SmartSuggest 502 error + Retry recovery
    fireEvent.click(screen.getByRole('button', { name: /Smart Suggest/i }));
    const suggestDialog = await screen.findByRole('dialog', { name: /Smart Suggest/i });
    await within(suggestDialog).findByText(/Firefly offline/i);
    fireEvent.click(within(suggestDialog).getByRole('button', { name: /Retry/i }));
    await within(suggestDialog).findByText(/All matching IOU/i);
  });

  it('runs SmartSuggestPeopleModal, enforces slot conflicts, and confirms attach & create', async () => {
    const suggestions: PersonSuggestion[] = [
      {
        mode: 'attach_existing',
        existing_person_id: 1,
        suggested_name: 'Martina Puccio',
        accounts: [
          {
            firefly_account_id: 6291663,
            account_type: 'liability',
            account_name: 'IOU Martina USD',
            currency_code: 'USD',
            slot_conflict: false,
            conflict_kind: null,
            conflict_reason: null,
            selected_by_default: true,
          },
          {
            firefly_account_id: 6291999,
            account_type: 'liability',
            account_name: 'IOU: Martina Puccio',
            currency_code: 'EUR',
            slot_conflict: true,
            conflict_kind: 'existing_person_slot',
            conflict_reason: 'Person already has a linked liability account for EUR',
            selected_by_default: false,
          },
        ],
      },
      {
        mode: 'create_new',
        existing_person_id: null,
        suggested_name: 'Duplicato Test',
        accounts: [
          {
            firefly_account_id: 6291901,
            account_type: 'liability',
            account_name: 'IOU Duplicato Test',
            currency_code: 'EUR',
            slot_conflict: false,
            conflict_kind: null,
            conflict_reason: null,
            selected_by_default: true,
          },
          {
            firefly_account_id: 6291902,
            account_type: 'liability',
            account_name: 'IOU: Duplicato Test',
            currency_code: 'EUR',
            slot_conflict: true,
            conflict_kind: 'duplicate_in_group',
            conflict_reason: 'Duplicate liability suggestion for EUR',
            selected_by_default: false,
          },
        ],
      },
    ];

    const requests: Array<{
      url: string;
      method: string;
      body: Record<string, unknown> | undefined;
    }> = [];
    spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url: String(url), method, body });
      if (String(url) === '/api/v1/people/suggestions' && method === 'GET') {
        return Response.json(suggestions);
      }
      if (String(url) === '/api/v1/people/1/accounts/bulk' && method === 'POST') {
        return Response.json(samplePeople[0], { status: 201 });
      }
      if (String(url) === '/api/v1/people' && method === 'POST') {
        return Response.json(
          {
            id: 50,
            display_name: body.display_name,
            notes: null,
            created_at: '2026-12-14T10:00:00Z',
            updated_at: '2026-12-14T10:00:00Z',
            firefly_enriched: true,
            accounts: [],
          },
          { status: 201 }
        );
      }
      throw new Error(`Unexpected ${method} ${url}`);
    });

    let changedCount = 0;
    render(
      <PeopleTab
        people={samplePeople}
        loading={false}
        expenseAccounts={expenseAccounts}
        liabilityAccounts={liabilityAccounts}
        revenueAccounts={revenueAccounts}
        refundMappedLiabilityIds={new Set([6291688])}
        onChanged={async () => {
          changedCount += 1;
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Smart Suggest/i }));
    const dialog = await screen.findByRole('dialog', { name: /Smart Suggest/i });
    await within(dialog).findByText('Attach to Existing People');
    expect(within(dialog).getByText('Create New People')).toBeTruthy();

    // Existing-person slot conflict must remain unchecked & disabled
    const existingConflictCb = within(dialog).getByLabelText(/IOU: Martina Puccio/) as HTMLInputElement;
    expect(existingConflictCb.checked).toBe(false);
    expect(existingConflictCb.disabled).toBe(true);

    // Intra-group duplicate sibling: initially 6291901 checked & 6291902 disabled
    const dup1 = within(dialog).getByLabelText(/IOU Duplicato Test/) as HTMLInputElement;
    const dup2 = within(dialog).getByLabelText(/IOU: Duplicato Test/) as HTMLInputElement;
    expect(dup1.checked).toBe(true);
    expect(dup2.checked).toBe(false);
    expect(dup2.disabled).toBe(true);

    // Unchecking dup1 unlocks dup2; selecting dup2 clears its amber duplicate badge
    fireEvent.click(dup1);
    expect(dup2.disabled).toBe(false);
    fireEvent.click(dup2);
    expect(dup2.checked).toBe(true);
    expect(within(dialog).queryByText('Duplicate liability suggestion for EUR')).toBeNull();

    // Rename create_new suggestion and confirm both cards in a single page refresh
    fireEvent.change(within(dialog).getByLabelText('Display name for Duplicato Test'), {
      target: { value: 'Duplicato Renamed' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm All Selected' }));

    await waitFor(() => expect(changedCount).toBe(1));
    expect(requests.slice(1)).toEqual([
      {
        url: '/api/v1/people/1/accounts/bulk',
        method: 'POST',
        body: {
          accounts: [{ firefly_account_id: 6291663, account_type: 'liability' }],
        },
      },
      {
        url: '/api/v1/people',
        method: 'POST',
        body: {
          display_name: 'Duplicato Renamed',
          accounts: [{ firefly_account_id: 6291902, account_type: 'liability' }],
        },
      },
    ]);
  });
});

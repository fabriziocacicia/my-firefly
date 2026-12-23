import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type {
  FireflyAssetAccount,
  FireflyBillBrief,
  FireflyExpenseAccountBrief,
  Person,
  SharedSubscription,
  SubscriptionExecuteResponse,
  SubscriptionPreviewRequest,
  SubscriptionPreviewResponse,
} from '../../types';
import { SharedSubscriptionsSection } from './SharedSubscriptionsSection';

afterEach(() => {
  cleanup();
  const maybeSpy = globalThis.fetch as unknown as { mockRestore?: () => void };
  if (maybeSpy.mockRestore) {
    maybeSpy.mockRestore();
  }
});

interface RecordedRequest {
  url: string;
  method: string;
  body: unknown;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const sampleAssetAccounts: FireflyAssetAccount[] = [
  {
    id: 201,
    name: 'Apple App Store Balance',
    current_balance: '5.50',
    active: true,
    currency_code: 'EUR',
    asset_type: 'digital_credit',
    is_exact_multiple: false,
    balance_discrepancy: 0,
  },
  {
    id: 202,
    name: 'Revolut',
    current_balance: '1200.00',
    active: true,
    currency_code: 'EUR',
    asset_type: 'bank_account',
    is_exact_multiple: false,
    balance_discrepancy: 0,
  },
  {
    id: 203,
    name: 'Fineco',
    current_balance: '3400.00',
    active: true,
    currency_code: 'EUR',
    asset_type: 'bank_account',
    is_exact_multiple: false,
    balance_discrepancy: 0,
  },
];

const sampleBills: FireflyBillBrief[] = [
  {
    id: 301,
    name: 'Spotify Family',
    active: true,
    amount_min: '20.99',
    amount_max: '20.99',
    currency_code: 'EUR',
    repeat_freq: 'monthly',
  },
  {
    id: 302,
    name: 'iCloud+ 2TB',
    active: true,
    amount_min: '9.99',
    amount_max: '9.99',
    currency_code: 'EUR',
    repeat_freq: 'monthly',
  },
];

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
        firefly_account_id: 601,
        account_type: 'liability',
        currency_code: 'EUR',
        account_name: 'IOU Martina Puccio',
        active: true,
        current_balance: '-5.00',
        created_at: '2026-12-14T10:00:00Z',
      },
    ],
  },
  {
    id: 2,
    display_name: 'Riccardo',
    notes: null,
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:00:00Z',
    firefly_enriched: true,
    accounts: [
      {
        firefly_account_id: 602,
        account_type: 'liability',
        currency_code: 'EUR',
        account_name: 'IOU Riccardo',
        active: true,
        current_balance: '-2.50',
        created_at: '2026-12-14T10:00:00Z',
      },
    ],
  },
  {
    id: 3,
    display_name: 'Enrico Casella',
    notes: null,
    created_at: '2026-12-14T10:00:00Z',
    updated_at: '2026-12-14T10:00:00Z',
    firefly_enriched: true,
    accounts: [
      {
        firefly_account_id: 603,
        account_type: 'liability',
        currency_code: 'USD',
        account_name: 'IOU Enrico USD',
        active: true,
        current_balance: '0.00',
        created_at: '2026-12-14T10:00:00Z',
      },
    ],
  },
];

function makeUnconfiguredSub(slug: 'spotify' | 'icloud'): SharedSubscription {
  const isSpotify = slug === 'spotify';
  return {
    id: isSpotify ? 1 : 2,
    slug,
    display_name: isSpotify ? 'Spotify' : 'iCloud+',
    title_template: isSpotify
      ? 'Abbonamento Spotify {month} {year}'
      : 'Abbonamento iCloud+ {month} {year}',
    default_month_offset: isSpotify ? 0 : 1,
    supports_mixed_credit: !isSpotify,
    currency_code: 'EUR',
    total_amount_cents: 0,
    self_weight: 1,
    default_rounding_target_person_id: null,
    personal_expense_account_id: null,
    personal_expense_account_name: null,
    bill_id: null,
    bill_name: null,
    credit_asset_account_id: null,
    credit_asset_account_name: null,
    live_credit_balance_cents: null,
    last_fallback_asset_account_id: null,
    last_fallback_asset_account_name: null,
    personal_category_name: null,
    member_category_name: null,
    personal_tags: [],
    member_tags: [],
    is_configured: false,
    missing_config_reasons: [
      'Monthly total amount must be greater than €0.00.',
      'Personal expense account is not configured.',
    ],
    firefly_enriched: true,
    max_participants: 6,
    members: [],
    created_at: '2026-12-15T10:00:00Z',
    updated_at: '2026-12-15T10:00:00Z',
  };
}

function makeConfiguredSpotify(): SharedSubscription {
  return {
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
    bill_id: 301,
    bill_name: 'Spotify Family',
    credit_asset_account_id: null,
    credit_asset_account_name: null,
    live_credit_balance_cents: null,
    last_fallback_asset_account_id: 202,
    last_fallback_asset_account_name: 'Revolut',
    personal_category_name: 'Abbonamenti',
    member_category_name: 'Spese Condivise',
    personal_tags: ['musica'],
    member_tags: ['split'],
    is_configured: true,
    missing_config_reasons: [],
    firefly_enriched: true,
    max_participants: 6,
    members: [
      {
        person_id: 1,
        display_name: 'Martina Puccio',
        weight: 1,
        sort_order: 0,
        liability_account_id: 601,
        liability_account_name: 'IOU Martina Puccio',
        has_valid_liability: true,
      },
    ],
    created_at: '2026-12-15T10:00:00Z',
    updated_at: '2026-12-15T10:00:00Z',
  };
}

function makeConfiguredICloud(liveCreditCents = 550): SharedSubscription {
  return {
    id: 2,
    slug: 'icloud',
    display_name: 'iCloud+',
    title_template: 'Abbonamento iCloud+ {month} {year}',
    default_month_offset: 1,
    supports_mixed_credit: true,
    currency_code: 'EUR',
    total_amount_cents: 999,
    self_weight: 1,
    default_rounding_target_person_id: null,
    personal_expense_account_id: 501,
    personal_expense_account_name: 'Apple',
    bill_id: 302,
    bill_name: 'iCloud+ 2TB',
    credit_asset_account_id: 201,
    credit_asset_account_name: 'Apple App Store Balance',
    live_credit_balance_cents: liveCreditCents,
    last_fallback_asset_account_id: 202,
    last_fallback_asset_account_name: 'Revolut',
    personal_category_name: 'Cloud',
    member_category_name: 'Spese Condivise',
    personal_tags: ['apple'],
    member_tags: ['split'],
    is_configured: true,
    missing_config_reasons: [],
    firefly_enriched: true,
    max_participants: 6,
    members: [
      {
        person_id: 1,
        display_name: 'Martina Puccio',
        weight: 1,
        sort_order: 0,
        liability_account_id: 601,
        liability_account_name: 'IOU Martina Puccio',
        has_valid_liability: true,
      },
      {
        person_id: 2,
        display_name: 'Riccardo',
        weight: 2,
        sort_order: 1,
        liability_account_id: 602,
        liability_account_name: 'IOU Riccardo',
        has_valid_liability: true,
      },
    ],
    created_at: '2026-12-15T10:00:00Z',
    updated_at: '2026-12-15T10:00:00Z',
  };
}

function installFetchMock(
  handler: (req: RecordedRequest) => Response | Promise<Response>
): RecordedRequest[] {
  const recorded: RecordedRequest[] = [];
  spyOn(globalThis, 'fetch').mockImplementation(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      let parsedBody: unknown = null;
      if (typeof init?.body === 'string') {
        parsedBody = JSON.parse(init.body);
      }
      const req: RecordedRequest = { url, method, body: parsedBody };
      recorded.push(req);
      return handler(req);
    }
  );
  return recorded;
}

const ITALIAN_MONTHS_LIST = [
  'Gennaio',
  'Febbraio',
  'Marzo',
  'Aprile',
  'Maggio',
  'Giugno',
  'Luglio',
  'Agosto',
  'Settembre',
  'Ottobre',
  'Novembre',
  'Dicembre',
];

function buildPreviewFromRequest(
  slug: 'spotify' | 'icloud',
  body: SubscriptionPreviewRequest,
  opts?: { requiresDuplicate?: boolean; warningMessage?: string }
): SubscriptionPreviewResponse {
  const monthName = ITALIAN_MONTHS_LIST[body.billing_month - 1] ?? 'Gennaio';
  const serviceLabel = slug === 'spotify' ? 'Spotify' : 'iCloud+';
  const description = `Abbonamento ${serviceLabel} ${monthName} ${body.billing_year}`;
  const isMartinaRounding = body.rounding_target_person_id === 1;
  const skipMartina = body.member_overrides?.some(
    (m) => m.person_id === 1 && m.weight === 0
  );

  const total = body.override_total_amount_cents ?? (slug === 'spotify' ? 2099 : 999);
  const credit = body.credit_amount_cents ?? 0;
  const card = total - credit;

  const shares =
    slug === 'spotify'
      ? [
          {
            recipient_key: 'self',
            person_id: null,
            display_name: 'Personal Share',
            weight: 1,
            amount_cents: isMartinaRounding ? 1050 : 1049,
            is_rounding_recipient: !isMartinaRounding,
            destination_account_id: 500,
            destination_account_name: 'Spotify',
            is_self: true,
          },
          ...(!skipMartina
            ? [
                {
                  recipient_key: 'person:1',
                  person_id: 1,
                  display_name: 'Martina Puccio',
                  weight: 1,
                  amount_cents: isMartinaRounding ? 1049 : 1050,
                  is_rounding_recipient: isMartinaRounding,
                  destination_account_id: 601,
                  destination_account_name: 'IOU Martina Puccio',
                  is_self: false,
                },
              ]
            : []),
        ]
      : [
          {
            recipient_key: 'self',
            person_id: null,
            display_name: 'Personal Share',
            weight: 1,
            amount_cents: isMartinaRounding ? 250 : 249,
            is_rounding_recipient: !isMartinaRounding,
            destination_account_id: 501,
            destination_account_name: 'Apple',
            is_self: true,
          },
          ...(!skipMartina
            ? [
                {
                  recipient_key: 'person:1',
                  person_id: 1,
                  display_name: 'Martina Puccio',
                  weight: 1,
                  amount_cents: isMartinaRounding ? 249 : 250,
                  is_rounding_recipient: isMartinaRounding,
                  destination_account_id: 601,
                  destination_account_name: 'IOU Martina Puccio',
                  is_self: false,
                },
              ]
            : []),
          {
            recipient_key: 'person:2',
            person_id: 2,
            display_name: 'Riccardo',
            weight: 2,
            amount_cents: 500,
            is_rounding_recipient: false,
            destination_account_id: 602,
            destination_account_name: 'IOU Riccardo',
            is_self: false,
          },
        ];

  const planned_transactions = [];
  if (credit > 0) {
    planned_transactions.push({
      role: 'credit' as const,
      source_account_id: 201,
      source_account_name: 'Apple App Store Balance',
      total_cents: credit,
      splits: [
        {
          recipient_key: 'self',
          display_name: 'Personal Share',
          is_self: true,
          amount_cents: 249,
          destination_account_id: 501,
          destination_account_name: 'Apple',
          category_name: 'Cloud',
          bill_id: 302,
          tags: ['apple'],
        },
        ...(credit > 249
          ? [
              {
                recipient_key: 'person:1',
                display_name: 'Martina Puccio',
                is_self: false,
                amount_cents: credit - 249,
                destination_account_id: 601,
                destination_account_name: 'IOU Martina Puccio',
                category_name: 'Spese Condivise',
                bill_id: null,
                tags: ['split'],
              },
            ]
          : []),
      ],
    });
  }
  if (card > 0) {
    planned_transactions.push({
      role: 'card' as const,
      source_account_id: body.fallback_asset_account_id ?? 202,
      source_account_name:
        body.fallback_asset_account_id === 203 ? 'Fineco' : 'Revolut',
      total_cents: card,
      splits: [
        ...(credit === 0 && slug === 'icloud'
          ? [
              {
                recipient_key: 'self',
                display_name: 'Personal Share',
                is_self: true,
                amount_cents: 249,
                destination_account_id: 501,
                destination_account_name: 'Apple',
                category_name: 'Cloud',
                bill_id: 302,
                tags: ['apple'],
              },
            ]
          : []),
        {
          recipient_key: 'person:2',
          display_name: 'Riccardo',
          is_self: false,
          amount_cents: card,
          destination_account_id: 602,
          destination_account_name: 'IOU Riccardo',
          category_name: 'Spese Condivise',
          bill_id: slug === 'spotify' ? 301 : null,
          tags: ['split'],
        },
      ],
    });
  }

  return {
    description,
    charge_timestamp: `${body.charge_date}T${body.charge_time}:00`,
    total_amount_cents: total,
    credit_amount_cents: credit,
    card_amount_cents: card,
    unit_ceil_cents: slug === 'spotify' ? 1050 : 250,
    remainder_cents: 1,
    active_rounding_target_person_id: isMartinaRounding ? 1 : null,
    shares,
    planned_transactions,
    warnings: opts?.warningMessage
      ? [{ code: 'member_share_split', message: opts.warningMessage }]
      : [],
    duplicate_matches: opts?.requiresDuplicate
      ? [
          {
            transaction_group_id: 9901,
            date: '2026-12-01',
            amount: '9.99',
            description,
            source_name: 'Revolut',
          },
        ]
      : [],
    requires_duplicate_confirmation: Boolean(opts?.requiresDuplicate),
  };
}

describe('SharedSubscriptionsSection', () => {
  it('renders unconfigured cards, enforces EUR IOU member eligibility, and saves config via PUT', async () => {
    const onMutation = mock(() => {});
    let subs: SharedSubscription[] = [
      makeUnconfiguredSub('spotify'),
      makeUnconfiguredSub('icloud'),
    ];
    const configuredICloud = makeConfiguredICloud();

    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions' && req.method === 'GET') {
        return jsonResponse(subs);
      }
      if (req.url === '/api/v1/people' && req.method === 'GET') {
        return jsonResponse(samplePeople);
      }
      if (req.url === '/api/v1/firefly/bills' && req.method === 'GET') {
        return jsonResponse(sampleBills);
      }
      if (req.url === '/api/v1/firefly/categories' && req.method === 'GET') {
        return jsonResponse([
          { id: 10, name: 'Subscriptions' },
          { id: 11, name: 'Purchase for others' },
        ]);
      }
      if (req.url === '/api/v1/firefly/tags' && req.method === 'GET') {
        return jsonResponse([
          { id: 20, name: 'Apple' },
          { id: 21, name: 'Splitwise' },
          { id: 22, name: 'Subscription' },
        ]);
      }
      if (req.url.startsWith('/api/v1/firefly/expense-accounts/search')) {
        const results: FireflyExpenseAccountBrief[] = [{ id: 501, name: 'Apple' }];
        return jsonResponse(results);
      }
      if (req.url === '/api/v1/shared-subscriptions/icloud' && req.method === 'PUT') {
        subs = [subs[0], configuredICloud];
        return jsonResponse(configuredICloud);
      }
      if (req.url === '/api/v1/shared-subscriptions/icloud/preview' && req.method === 'POST') {
        return jsonResponse(
          buildPreviewFromRequest('icloud', req.body as SubscriptionPreviewRequest)
        );
      }
      return jsonResponse({ detail: `Unhandled ${req.method} ${req.url}` }, 404);
    });

    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} onMutation={onMutation} />);

    const configButtons = await screen.findAllByRole('button', {
      name: 'Configure iCloud+',
    });
    expect(configButtons.length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText('Monthly total amount must be greater than €0.00.')
        .length
    ).toBe(2);

    fireEvent.click(configButtons[configButtons.length - 1]);

    const dialog = await screen.findByRole('dialog');
    const modal = within(dialog);

    // Enrico only has a USD IOU -> disabled with clear message
    const enricoCheckbox = modal.getByRole('checkbox', {
      name: 'Include Enrico Casella',
    }) as HTMLInputElement;
    expect(enricoCheckbox.disabled).toBe(true);
    expect(
      modal.getByText(/No EUR IOU linked — configure in Accounts & Chains/)
    ).toBeTruthy();

    fireEvent.change(modal.getByLabelText(/Total Monthly Amount/i), {
      target: { value: '9.99' },
    });

    const expenseInput = modal.getByRole('combobox', {
      name: /Personal Expense Account/i,
    });
    fireEvent.change(expenseInput, { target: { value: 'Apple' } });
    const storeListbox = await modal.findByRole('listbox', {
      name: 'Store suggestions',
    });
    const appleOption = await within(storeListbox).findByRole('option', {
      name: /Apple/,
    });
    fireEvent.mouseDown(appleOption);

    const billInput = modal.getByRole('combobox', { name: /Firefly Bill/i });
    fireEvent.focus(billInput);
    fireEvent.change(billInput, { target: { value: 'iCloud' } });
    const billListbox = await screen.findByRole('listbox', {
      name: 'Firefly bill suggestions',
    });
    const icloudBillOption = await within(billListbox).findByRole('option', {
      name: /iCloud\+ 2TB/,
    });
    fireEvent.mouseDown(icloudBillOption);
    expect(modal.getByText('€9.99 • monthly')).toBeTruthy();

    const creditAccountInput = modal.getByRole('combobox', {
      name: /Apple \/ Digital Credit Asset Account/i,
    });
    fireEvent.focus(creditAccountInput);
    const creditListbox = await screen.findByRole('listbox', {
      name: 'Apple / Digital Credit asset accounts',
    });
    fireEvent.mouseDown(
      within(creditListbox).getByRole('option', {
        name: /Apple App Store Balance/i,
      })
    );

    const personalCatInput = modal.getByRole('combobox', {
      name: /Personal Split Category/i,
    });
    fireEvent.focus(personalCatInput);
    const subsCatOption = await modal.findByRole('option', {
      name: 'Subscriptions',
    });
    fireEvent.click(subsCatOption);

    const memberCatInput = modal.getByRole('combobox', {
      name: /Member IOU Split Category/i,
    });
    fireEvent.focus(memberCatInput);
    const iouCatOption = await modal.findByRole('option', {
      name: 'Purchase for others',
    });
    fireEvent.click(iouCatOption);

    expect(modal.getByText('1 / 6 people')).toBeTruthy();
    expect(modal.getByText('You + 0 shared')).toBeTruthy();
    expect(modal.getByText('Participants (You + 0 selected) — pinned')).toBeTruthy();

    const selfShareRow = modal.getByTestId('self-share-preview');
    expect(within(selfShareRow).getByText('→ Apple')).toBeTruthy();
    expect(within(selfShareRow).getByText('1x share')).toBeTruthy();
    expect(within(selfShareRow).getByText('€9.99')).toBeTruthy();

    fireEvent.click(modal.getByRole('checkbox', { name: 'Include Martina Puccio' }));
    expect(modal.getByText('Participants (You + 1 selected) — pinned')).toBeTruthy();
    expect(modal.getByText('2 / 6 people')).toBeTruthy();
    expect(modal.getByText('You + 1 shared')).toBeTruthy();
    expect(within(selfShareRow).getByText('€4.99')).toBeTruthy();
    expect(within(selfShareRow).getByText('-€0.01')).toBeTruthy();

    // Filter shared members by IOU account name: Martina stays pinned at top while Enrico is filtered out
    const memberFilterInput = modal.getByLabelText(
      'Filter shared members by name or IOU account'
    );
    fireEvent.change(memberFilterInput, { target: { value: 'IOU Riccardo' } });
    expect(modal.getByRole('checkbox', { name: 'Include Martina Puccio' })).toBeTruthy();
    expect(modal.queryByRole('checkbox', { name: 'Include Enrico Casella' })).toBeNull();
    expect(modal.getByText('Showing 1 available match (1 selected)')).toBeTruthy();

    fireEvent.click(modal.getByRole('checkbox', { name: 'Include Riccardo' }));
    fireEvent.change(modal.getByLabelText('Shares for Riccardo'), {
      target: { value: '2' },
    });
    expect(modal.getByText('Participants (You + 2 selected) — pinned')).toBeTruthy();
    expect(modal.getByText('3 / 6 people')).toBeTruthy();
    expect(modal.getByText('You + 2 shared')).toBeTruthy();
    expect(within(selfShareRow).getByText('€2.49')).toBeTruthy();
    expect(within(selfShareRow).getByText('-€0.01')).toBeTruthy();

    const martinaRow = modal.getByTestId('member-share-preview-1');
    expect(within(martinaRow).getByText('€2.50')).toBeTruthy();
    const riccardoRow = modal.getByTestId('member-share-preview-2');
    expect(within(riccardoRow).getByText('€5.00')).toBeTruthy();

    // Switching the rounding recipient moves the -€0.01 badge and exact discount away from You
    const roundingButton = modal.getByRole('combobox', {
      name: 'Default -0.01 € Rounding Recipient',
    });
    fireEvent.click(roundingButton);
    let roundingListbox = await screen.findByRole('listbox', {
      name: 'Default rounding recipient options',
    });
    fireEvent.mouseDown(
      within(roundingListbox).getByRole('option', { name: /Martina Puccio/i })
    );
    expect(within(selfShareRow).getByText('€2.50')).toBeTruthy();
    expect(within(selfShareRow).queryByText('-€0.01')).toBeNull();
    expect(within(martinaRow).getByText('€2.49')).toBeTruthy();
    expect(within(martinaRow).getByText('-€0.01')).toBeTruthy();

    // Restore You as default rounding recipient before saving
    fireEvent.click(roundingButton);
    roundingListbox = await screen.findByRole('listbox', {
      name: 'Default rounding recipient options',
    });
    fireEvent.mouseDown(
      within(roundingListbox).getByRole('option', {
        name: /You \(Personal — default\)/i,
      })
    );
    expect(within(selfShareRow).getByText('€2.49')).toBeTruthy();
    expect(within(selfShareRow).getByText('-€0.01')).toBeTruthy();

    fireEvent.click(modal.getByRole('button', { name: 'Clear member filter' }));
    expect(modal.getByRole('checkbox', { name: 'Include Enrico Casella' })).toBeTruthy();

    const personalTagsInput = modal.getByRole('combobox', {
      name: /Personal Split Tags/i,
    });
    fireEvent.focus(personalTagsInput);
    const personalTagsListbox = await screen.findByRole('listbox', {
      name: 'Personal Split Tags suggestions',
    });
    const appleTagOption = await within(personalTagsListbox).findByRole('option', {
      name: 'Apple',
    });
    fireEvent.mouseDown(appleTagOption);

    const memberTagsInput = modal.getByRole('combobox', {
      name: /Member IOU Split Tags/i,
    });
    fireEvent.focus(memberTagsInput);
    const memberTagsListbox = await screen.findByRole('listbox', {
      name: 'Member IOU Split Tags suggestions',
    });
    const splitwiseTagOption = await within(memberTagsListbox).findByRole('option', {
      name: 'Splitwise',
    });
    fireEvent.mouseDown(splitwiseTagOption);

    fireEvent.click(modal.getByRole('button', { name: 'Save Configuration' }));
    expect(modal.queryByRole('alert')?.textContent ?? null).toBeNull();

    await waitFor(() => {
      const putCall = recorded.find(
        (r) =>
          r.url === '/api/v1/shared-subscriptions/icloud' && r.method === 'PUT'
      );
      expect(putCall).toBeTruthy();
      expect(putCall?.body).toEqual({
        currency_code: 'EUR',
        total_amount_cents: 999,
        self_weight: 1,
        default_rounding_target_person_id: null,
        personal_expense_account_id: 501,
        bill_id: 302,
        credit_asset_account_id: 201,
        personal_category_name: 'Subscriptions',
        member_category_name: 'Purchase for others',
        personal_tags: ['Apple'],
        member_tags: ['Splitwise'],
        members: [
          { person_id: 1, weight: 1 },
          { person_id: 2, weight: 2 },
        ],
      });
      expect(recorded.some((r) => r.url === '/api/v1/categories')).toBe(false);
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText(/Live balance: €5\.50/)).toBeTruthy();
      expect(onMutation).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Log iCloud+ Payment' })).toBeTruthy();
    });
    expect(
      recorded.some((r) => r.url === '/api/v1/shared-subscriptions/icloud/preview')
    ).toBe(false);
  });

  it('auto-suggests billing month/year (offset 0 vs +1 Dec->Jan) and respects manual edits', async () => {
    const subs = [makeConfiguredSpotify(), makeConfiguredICloud()];
    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse(subs);
      if (req.url === '/api/v1/people') return jsonResponse(samplePeople);
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (req.url === '/api/v1/shared-subscriptions/spotify/preview') {
        return jsonResponse(
          buildPreviewFromRequest('spotify', req.body as SubscriptionPreviewRequest)
        );
      }
      if (req.url === '/api/v1/shared-subscriptions/icloud/preview') {
        return jsonResponse(
          buildPreviewFromRequest('icloud', req.body as SubscriptionPreviewRequest)
        );
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Log Spotify Payment' })
    );
    const spotifyDialog = await screen.findByRole('dialog');
    const spotifyModal = within(spotifyDialog);

    const spotifyDateInput = spotifyModal.getByLabelText('Charge Date', {
      selector: '#spotify-charge-date',
    }) as HTMLInputElement;
    fireEvent.change(spotifyDateInput, { target: { value: '2026-12-28' } });

    const spotifyMonth = spotifyModal.getByRole('combobox', {
      name: 'Spotify billing month',
    });
    const spotifyYear = spotifyModal.getByLabelText(
      'Spotify billing year'
    ) as HTMLInputElement;
    expect(spotifyMonth.textContent).toContain('Dicembre');
    expect(spotifyYear.value).toBe('2026');

    fireEvent.click(spotifyModal.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Log iCloud+ Payment' }));
    const icloudDialog = await screen.findByRole('dialog');
    const icloudModal = within(icloudDialog);

    const iCloudDateInput = icloudModal.getByLabelText('Charge Date', {
      selector: '#icloud-charge-date',
    }) as HTMLInputElement;
    fireEvent.change(iCloudDateInput, { target: { value: '2026-12-28' } });

    const icloudMonth = icloudModal.getByRole('combobox', {
      name: 'iCloud+ billing month',
    });
    const icloudYear = icloudModal.getByLabelText(
      'iCloud+ billing year'
    ) as HTMLInputElement;

    expect(icloudMonth.textContent).toContain('Gennaio');
    expect(icloudYear.value).toBe('2027');

    // Stepper shifts iCloud+ manually to Febbraio 2027
    fireEvent.click(
      icloudModal.getByRole('button', { name: 'iCloud+ next billing month' })
    );
    expect(icloudMonth.textContent).toContain('Febbraio');
    expect(icloudYear.value).toBe('2027');

    // Changing charge_date after manual override keeps Febbraio 2027 until reset
    fireEvent.change(iCloudDateInput, { target: { value: '2026-11-10' } });
    expect(icloudMonth.textContent).toContain('Febbraio');
    expect(icloudYear.value).toBe('2027');

    await waitFor(() => {
      const lastICloudPreview = [...recorded]
        .reverse()
        .find((r) => r.url === '/api/v1/shared-subscriptions/icloud/preview');
      expect(lastICloudPreview).toBeTruthy();
      const body = lastICloudPreview?.body as SubscriptionPreviewRequest;
      expect(body.billing_month).toBe(2);
      expect(body.billing_year).toBe(2027);
    });

    // Reset snaps back to Nov + 1 = Dicembre 2026
    fireEvent.click(icloudModal.getByRole('button', { name: 'Reset suggestion' }));
    expect(icloudMonth.textContent).toContain('Dicembre');
    expect(icloudYear.value).toBe('2026');
  });

  it('relocates -0.01 EUR interactively, collapses single-TX details by default, and sends monthly overrides without saving config', async () => {
    const subs = [makeConfiguredSpotify()];
    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse(subs);
      if (req.url === '/api/v1/people') return jsonResponse(samplePeople);
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (req.url === '/api/v1/shared-subscriptions/spotify/preview') {
        return jsonResponse(
          buildPreviewFromRequest('spotify', req.body as SubscriptionPreviewRequest)
        );
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} />);

    // Compact launcher card shows exact self share without triggering /preview yet
    expect(await screen.findByText(/2 people • You €10\.49 \+ 1 shared/)).toBeTruthy();
    expect(
      recorded.some((r) => r.url === '/api/v1/shared-subscriptions/spotify/preview')
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Log Spotify Payment' }));
    const modal = within(await screen.findByRole('dialog'));

    // Initial preview shows Give -0.01 € for Martina Puccio and collapses 1-TX details by default
    const giveRoundingBtn = await modal.findByRole('button', { name: 'Give -0.01 €' });
    const txDetailsToggle = modal.getByRole('button', {
      name: /Planned Firefly Transactions/i,
    });
    expect(txDetailsToggle.getAttribute('aria-expanded')).toBe('false');
    expect(modal.queryByText('Card TX')).toBeNull();

    // Expanding shows Card TX breakdown
    fireEvent.click(txDetailsToggle);
    expect(txDetailsToggle.getAttribute('aria-expanded')).toBe('true');
    expect(modal.getByText('Card TX')).toBeTruthy();

    fireEvent.click(giveRoundingBtn);

    await waitFor(() => {
      const lastPreview = [...recorded]
        .reverse()
        .find((r) => r.url === '/api/v1/shared-subscriptions/spotify/preview');
      expect((lastPreview?.body as SubscriptionPreviewRequest).rounding_target_person_id).toBe(1);
    });

    // Open one-off overrides drawer and skip Martina (weight 0)
    fireEvent.click(modal.getByRole('button', { name: /This month only/i }));
    fireEvent.change(modal.getByLabelText('Monthly shares for Martina Puccio'), {
      target: { value: '0' },
    });

    await waitFor(() => {
      const lastPreview = [...recorded]
        .reverse()
        .find((r) => r.url === '/api/v1/shared-subscriptions/spotify/preview');
      const body = lastPreview?.body as SubscriptionPreviewRequest;
      expect(body.member_overrides).toEqual([{ person_id: 1, weight: 0 }]);
      // Since Martina has weight 0, client omits rounding_target_person_id: 1
      expect(body.rounding_target_person_id).toBeUndefined();
    });

    expect(recorded.some((r) => r.method === 'PUT')).toBe(false);
  });

  it('handles iCloud+ mixed credit chips, duplicate confirmation gate, execute, and 502 error', async () => {
    let currentSub = makeConfiguredICloud(550);
    let failNextExecute = false;

    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse([currentSub]);
      if (req.url === '/api/v1/people') return jsonResponse(samplePeople);
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (req.url === '/api/v1/shared-subscriptions/icloud/preview') {
        const body = req.body as SubscriptionPreviewRequest;
        return jsonResponse(
          buildPreviewFromRequest('icloud', body, {
            requiresDuplicate: true,
            warningMessage:
              body.credit_amount_cents > 249
                ? 'Apple credit exceeds your personal share; Martina Puccio IOU was split across Credit TX and Card TX.'
                : undefined,
          })
        );
      }
      if (req.url === '/api/v1/shared-subscriptions/icloud/execute') {
        if (failNextExecute) {
          return jsonResponse(
            {
              detail:
                'Credit transaction #7101 succeeded in Firefly, but fallback card transaction failed: gateway timeout.',
            },
            502
          );
        }
        currentSub = makeConfiguredICloud(0);
        const execResp: SubscriptionExecuteResponse = {
          slug: 'icloud',
          description: 'Abbonamento iCloud+ Gennaio 2027',
          charge_timestamp: '2026-12-16T09:00:00',
          total_amount_cents: 999,
          credit_amount_cents: 550,
          card_amount_cents: 449,
          transactions_created: 2,
          created_transactions: [
            {
              role: 'credit',
              firefly_transaction_id: 7001,
              source_account_id: 201,
              source_account_name: 'Apple App Store Balance',
              total_cents: 550,
              split_count: 2,
            },
            {
              role: 'card',
              firefly_transaction_id: 7002,
              source_account_id: 202,
              source_account_name: 'Revolut',
              total_cents: 449,
              split_count: 1,
            },
          ],
          warnings: [],
        };
        return jsonResponse(execResp, 201);
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    const onMutation = mock(() => {});
    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} onMutation={onMutation} />);

    // Open iCloud+ Log Payment modal
    fireEvent.click(
      await screen.findByRole('button', { name: 'Log iCloud+ Payment' })
    );
    const modal = within(await screen.findByRole('dialog'));

    // Wait for initial preview with duplicate prompt, auto-expanded Credit TX + Card TX, Bill pill, warning
    await modal.findByText(/Possible duplicate found in Firefly/i);
    await modal.findByRole('button', {
      name: /Planned Firefly Transactions/i,
      expanded: true,
    });
    expect(modal.getByText('Credit TX')).toBeTruthy();
    expect(modal.getByText('Card TX')).toBeTruthy();
    expect(modal.getByText('Bill')).toBeTruthy();
    expect(
      modal.getByText(/Apple credit exceeds your personal share/i)
    ).toBeTruthy();

    const creditInput = modal.getByLabelText(/Credit Used/i) as HTMLInputElement;
    expect(creditInput.value).toBe('5.50');

    // Quick chip 0 € updates credit to 0.00 and Max restores 5.50
    fireEvent.click(modal.getByRole('button', { name: '0 €' }));
    expect(creditInput.value).toBe('0.00');
    fireEvent.click(modal.getByRole('button', { name: 'Max' }));
    expect(creditInput.value).toBe('5.50');

    await waitFor(() => {
      const lastPreview = [...recorded]
        .reverse()
        .find((r) => r.url === '/api/v1/shared-subscriptions/icloud/preview');
      expect((lastPreview?.body as SubscriptionPreviewRequest).credit_amount_cents).toBe(
        550
      );
    });

    // Execute is disabled until duplicate checkbox is checked
    const submitBtn = modal.getByRole('button', {
      name: /Post "Abbonamento iCloud\+/i,
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(
      modal.getByRole('checkbox', {
        name: /Confirm posting anyway/i,
      })
    );
    await waitFor(() => {
      expect(submitBtn.disabled).toBe(false);
    });

    // First verify partial-failure 502 error displays TX1 ID cleanly without losing form
    failNextExecute = true;
    fireEvent.click(submitBtn);

    await modal.findByText(/Credit transaction #7101 succeeded in Firefly/i);
    expect(onMutation).toHaveBeenCalledTimes(1);

    // Now succeed on retry
    const previewCallsBeforeSuccess = recorded.filter(
      (r) => r.url === '/api/v1/shared-subscriptions/icloud/preview'
    ).length;
    failNextExecute = false;
    fireEvent.click(submitBtn);

    // Creation modal is replaced immediately by the dedicated confirmation modal
    await waitFor(() => {
      expect(
        Boolean(screen.queryByRole('heading', { name: 'Log iCloud+ Payment' }))
      ).toBe(false);
      expect(
        Boolean(screen.queryByText(/Possible duplicate found in Firefly/i))
      ).toBe(false);
      expect(
        screen.getByRole('heading', { name: 'Payment Posted to Firefly' })
      ).toBeTruthy();
    });

    const successModal = within(screen.getByRole('dialog'));
    expect(successModal.getByText('Abbonamento iCloud+ Gennaio 2027')).toBeTruthy();
    expect(successModal.getByText('#7001')).toBeTruthy();
    expect(successModal.getByText('#7002')).toBeTruthy();
    expect(onMutation).toHaveBeenCalledTimes(2);

    const executeCall = [...recorded]
      .reverse()
      .find((r) => r.url === '/api/v1/shared-subscriptions/icloud/execute');
    expect((executeCall?.body as { allow_duplicate: boolean }).allow_duplicate).toBe(true);

    // Live balance refreshed to €0.00 inside success modal, with zero extra /preview calls
    await waitFor(() => {
      expect(successModal.getByText('Live balance: €0.00')).toBeTruthy();
    });
    await new Promise((r) => setTimeout(r, 160));
    expect(
      recorded.filter((r) => r.url === '/api/v1/shared-subscriptions/icloud/preview').length
    ).toBe(previewCallsBeforeSuccess);

    fireEvent.click(successModal.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('preserves unmodified members when overriding one member on a multi-member subscription', async () => {
    const icloud = makeConfiguredICloud(0);
    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse([icloud]);
      if (req.url === '/api/v1/people') return jsonResponse(samplePeople);
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (req.url === '/api/v1/shared-subscriptions/icloud/preview') {
        return jsonResponse(
          buildPreviewFromRequest('icloud', req.body as SubscriptionPreviewRequest)
        );
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Log iCloud+ Payment' })
    );
    const modal = within(await screen.findByRole('dialog'));

    await modal.findByRole('button', { name: /This month only/i });
    fireEvent.click(modal.getByRole('button', { name: /This month only/i }));

    // Skip Martina (0) while leaving Riccardo blank -> both must be sent with Riccardo weight=2
    fireEvent.change(modal.getByLabelText('Monthly shares for Martina Puccio'), {
      target: { value: '0' },
    });

    await waitFor(() => {
      const lastPreview = [...recorded]
        .reverse()
        .find((r) => r.url === '/api/v1/shared-subscriptions/icloud/preview');
      const body = lastPreview?.body as SubscriptionPreviewRequest | undefined;
      expect(body?.member_overrides).toEqual([
        { person_id: 1, weight: 0 },
        { person_id: 2, weight: 2 },
      ]);
    });
  });

  it('blocks saving config modal when People failed to load and pauses /preview while assetAccounts load', async () => {
    const subs = [makeConfiguredSpotify()];
    const recorded = installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse(subs);
      if (req.url === '/api/v1/people') {
        return jsonResponse({ detail: 'Database locked' }, 500);
      }
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      if (req.url === '/api/v1/shared-subscriptions/spotify/preview') {
        return jsonResponse(
          buildPreviewFromRequest('spotify', req.body as SubscriptionPreviewRequest)
        );
      }
      return jsonResponse({ detail: 'not found' }, 404);
    });

    const { rerender } = render(
      <SharedSubscriptionsSection
        assetAccounts={[]}
        assetAccountsLoading={true}
      />
    );

    const configureBtn = await screen.findByRole('button', {
      name: 'Configure Spotify',
    });

    // Open modal while peopleLoadError is active -> Save is disabled + alert shown
    fireEvent.click(configureBtn);
    const dialog = await screen.findByRole('dialog');
    const modal = within(dialog);
    expect(modal.getByRole('alert').textContent).toContain('People list failed to load');
    const saveBtn = modal.getByRole('button', {
      name: 'Save Configuration',
    }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    // Dragging from inside the modal and releasing on the backdrop must NOT close it
    const totalInput = modal.getByLabelText(/Total Monthly Amount/i);
    fireEvent.pointerDown(totalInput);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Genuine click on backdrop closes it
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(Boolean(screen.queryByRole('dialog'))).toBe(false);

    // Open Log Payment modal while assetAccountsLoading is true -> NO /preview yet
    fireEvent.click(screen.getByRole('button', { name: 'Log Spotify Payment' }));
    await screen.findByRole('dialog');
    await new Promise((r) => setTimeout(r, 180));
    expect(
      recorded.some((r) => r.url === '/api/v1/shared-subscriptions/spotify/preview')
    ).toBe(false);

    // Once assetAccounts finish loading, /preview fires normally with Revolut
    rerender(
      <SharedSubscriptionsSection
        assetAccounts={sampleAssetAccounts}
        assetAccountsLoading={false}
      />
    );
    await waitFor(() => {
      const previewCall = recorded.find(
        (r) => r.url === '/api/v1/shared-subscriptions/spotify/preview'
      );
      expect(previewCall).toBeTruthy();
      expect(
        (previewCall?.body as SubscriptionPreviewRequest).fallback_asset_account_id
      ).toBe(202);
    });
  });

  it('enforces max 6 participants (You + 5 shared) in SharedSubscriptionConfigModal', async () => {
    const sixEurPeople: Person[] = [1, 2, 3, 4, 5, 6].map((id) => ({
      id,
      display_name: `Person ${id}`,
      notes: null,
      created_at: '2026-12-14T10:00:00Z',
      updated_at: '2026-12-14T10:00:00Z',
      firefly_enriched: true,
      accounts: [
        {
          firefly_account_id: 700 + id,
          account_type: 'liability',
          currency_code: 'EUR',
          account_name: `IOU Person ${id}`,
          active: true,
          current_balance: '0.00',
          created_at: '2026-12-14T10:00:00Z',
        },
      ],
    }));

    const subs = [makeUnconfiguredSub('spotify')];
    installFetchMock((req) => {
      if (req.url === '/api/v1/shared-subscriptions') return jsonResponse(subs);
      if (req.url === '/api/v1/people') return jsonResponse(sixEurPeople);
      if (req.url === '/api/v1/firefly/bills') return jsonResponse(sampleBills);
      if (req.url === '/api/v1/firefly/categories') return jsonResponse([]);
      if (req.url === '/api/v1/firefly/tags') return jsonResponse([]);
      return jsonResponse({ detail: 'not found' }, 404);
    });

    render(<SharedSubscriptionsSection assetAccounts={sampleAssetAccounts} />);

    const configureButtons = await screen.findAllByRole('button', {
      name: 'Configure Spotify',
    });
    fireEvent.click(configureButtons[0]);
    const dialog = await screen.findByRole('dialog');
    const modal = within(dialog);

    expect(modal.getByText('1 / 6 people')).toBeTruthy();
    expect(modal.getByText('5 spots left')).toBeTruthy();

    for (const id of [1, 2, 3, 4, 5]) {
      fireEvent.click(modal.getByRole('checkbox', { name: `Include Person ${id}` }));
    }

    expect(modal.getByText('6 / 6 people')).toBeTruthy();
    expect(modal.getByText('You + 5 shared')).toBeTruthy();
    expect(modal.getByText('Full')).toBeTruthy();
    expect(modal.queryByText('Max 6 reached')).toBeNull();
    expect(
      modal.getByText(
        /All 6 spots are filled \(You \+ 5\)\. Remove someone above to add another person\./i
      )
    ).toBeTruthy();
    expect(
      modal.queryByLabelText('Filter shared members by name or IOU account')
    ).toBeNull();
    expect(
      modal.queryByRole('checkbox', { name: 'Include Person 6' })
    ).toBeNull();

    // Unchecking a selected member restores the search box and unselected directory
    fireEvent.click(modal.getByRole('checkbox', { name: 'Include Person 1' }));
    expect(modal.getByText('5 / 6 people')).toBeTruthy();
    expect(modal.getByText('1 spot left')).toBeTruthy();
    expect(
      modal.getByLabelText('Filter shared members by name or IOU account')
    ).toBeTruthy();
    expect(
      (modal.getByRole('checkbox', { name: 'Include Person 6' }) as HTMLInputElement)
        .disabled
    ).toBe(false);

    fireEvent.click(modal.getByRole('checkbox', { name: 'Include Person 6' }));
    expect(modal.getByText('6 / 6 people')).toBeTruthy();
    expect(modal.queryByRole('checkbox', { name: 'Include Person 1' })).toBeNull();
  });
});

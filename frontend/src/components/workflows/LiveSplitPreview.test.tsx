import { describe, expect, it } from 'bun:test';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React, { useLayoutEffect, useRef } from 'react';
import type { SubscriptionPreviewResponse } from '../../types';
import { LiveSplitPreview } from './LiveSplitPreview';

function makeSingleTxPreview(
  overrides: Partial<SubscriptionPreviewResponse> = {}
): SubscriptionPreviewResponse {
  return {
    description: 'Abbonamento Spotify Dicembre 2026',
    charge_timestamp: '2026-12-16T09:00:00',
    total_amount_cents: 2099,
    credit_amount_cents: 0,
    card_amount_cents: 2099,
    unit_ceil_cents: 1050,
    remainder_cents: 1,
    active_rounding_target_person_id: null,
    shares: [
      {
        recipient_key: 'self',
        person_id: null,
        display_name: 'Personal Share',
        weight: 1,
        amount_cents: 1049,
        is_rounding_recipient: true,
        destination_account_id: 500,
        destination_account_name: 'Spotify',
        is_self: true,
      },
    ],
    planned_transactions: [
      {
        role: 'card',
        source_account_id: 202,
        source_account_name: 'Revolut',
        total_cents: 2099,
        splits: [
          {
            recipient_key: 'self',
            display_name: 'Personal Share',
            is_self: true,
            amount_cents: 1049,
            destination_account_id: 500,
            destination_account_name: 'Spotify',
            category_name: 'Abbonamenti',
            bill_id: 301,
            tags: ['musica'],
          },
        ],
      },
    ],
    warnings: [],
    duplicate_matches: [],
    requires_duplicate_confirmation: false,
    ...overrides,
  };
}

function makeMultiTxPreview(
  overrides: Partial<SubscriptionPreviewResponse> = {}
): SubscriptionPreviewResponse {
  return {
    description: 'Abbonamento iCloud+ Gennaio 2027',
    charge_timestamp: '2026-12-16T09:00:00',
    total_amount_cents: 999,
    credit_amount_cents: 550,
    card_amount_cents: 449,
    unit_ceil_cents: 250,
    remainder_cents: 1,
    active_rounding_target_person_id: null,
    shares: [
      {
        recipient_key: 'self',
        person_id: null,
        display_name: 'Personal Share',
        weight: 1,
        amount_cents: 249,
        is_rounding_recipient: true,
        destination_account_id: 501,
        destination_account_name: 'Apple',
        is_self: true,
      },
    ],
    planned_transactions: [
      {
        role: 'credit',
        source_account_id: 201,
        source_account_name: 'Apple App Store Balance',
        total_cents: 550,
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
        ],
      },
      {
        role: 'card',
        source_account_id: 202,
        source_account_name: 'Revolut',
        total_cents: 449,
        splits: [
          {
            recipient_key: 'person:1',
            display_name: 'Martina Puccio',
            is_self: false,
            amount_cents: 449,
            destination_account_id: 601,
            destination_account_name: 'IOU Martina Puccio',
            category_name: 'Spese Condivise',
            bill_id: null,
            tags: ['split'],
          },
        ],
      },
    ],
    warnings: [
      {
        code: 'member_share_split',
        message: 'Apple credit exceeds your personal share.',
      },
    ],
    duplicate_matches: [
      {
        transaction_group_id: 9901,
        date: '2026-12-01',
        amount: '9.99',
        description: 'Abbonamento iCloud+ Gennaio 2027',
        source_name: 'Revolut',
      },
    ],
    requires_duplicate_confirmation: true,
    ...overrides,
  };
}

describe('LiveSplitPreview', () => {
  it('renders auto-expanded Credit TX details in the same DOM commit as the preview (no collapsed flash)', () => {
    interface CommitSnapshot {
      hasCreditTx: boolean;
      hasCardTx: boolean;
      hasBill: boolean;
      ariaExpanded: string | null;
    }

    const commitSnapshots: CommitSnapshot[] = [];

    function Harness({
      preview,
      loading,
    }: {
      preview: SubscriptionPreviewResponse | null;
      loading: boolean;
    }) {
      const hostRef = useRef<HTMLDivElement>(null);

      useLayoutEffect(() => {
        const node = hostRef.current;
        if (!node) return;
        const text = node.textContent ?? '';
        if (!text.includes('Possible duplicate found in Firefly')) return;
        const toggleBtn = within(node).queryByRole('button', {
          name: /Planned Firefly Transactions/i,
        });
        commitSnapshots.push({
          hasCreditTx: text.includes('Credit TX'),
          hasCardTx: text.includes('Card TX'),
          hasBill: text.includes('Bill'),
          ariaExpanded: toggleBtn?.getAttribute('aria-expanded') ?? null,
        });
      });

      return (
        <div ref={hostRef}>
          <LiveSplitPreview
            preview={preview}
            loading={loading}
            error={null}
            allowDuplicate={false}
            onAllowDuplicateChange={() => {}}
            onSelectRoundingTarget={() => {}}
          />
        </div>
      );
    }

    const { rerender } = render(<Harness preview={null} loading={true} />);
    rerender(<Harness preview={makeMultiTxPreview()} loading={false} />);

    expect(commitSnapshots.length).toBeGreaterThanOrEqual(1);
    for (const snapshot of commitSnapshots) {
      expect(snapshot.hasCreditTx).toBe(true);
      expect(snapshot.hasCardTx).toBe(true);
      expect(snapshot.hasBill).toBe(true);
      expect(snapshot.ariaExpanded).toBe('true');
    }
  });

  it('preserves manual toggle and resets expansion across autoExpandTxDetails transitions', () => {
    const baseProps = {
      loading: false,
      error: null,
      allowDuplicate: false,
      onAllowDuplicateChange: () => {},
      onSelectRoundingTarget: () => {},
    };

    const { rerender } = render(
      <LiveSplitPreview {...baseProps} preview={makeSingleTxPreview()} />
    );

    const getToggle = () =>
      screen.getByRole('button', { name: /Planned Firefly Transactions/i });

    expect(getToggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Card TX')).toBeNull();

    // Manual expand/collapse on single-TX preview
    fireEvent.click(getToggle());
    expect(getToggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Card TX')).toBeTruthy();

    fireEvent.click(getToggle());
    expect(getToggle().getAttribute('aria-expanded')).toBe('false');

    // false -> true auto-expands
    rerender(<LiveSplitPreview {...baseProps} preview={makeMultiTxPreview()} />);
    expect(getToggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Credit TX')).toBeTruthy();

    // Manual collapse while autoExpandTxDetails remains true persists across preview updates
    fireEvent.click(getToggle());
    expect(getToggle().getAttribute('aria-expanded')).toBe('false');

    rerender(
      <LiveSplitPreview
        {...baseProps}
        preview={makeMultiTxPreview({
          description: 'Abbonamento iCloud+ Febbraio 2027',
        })}
      />
    );
    expect(getToggle().getAttribute('aria-expanded')).toBe('false');

    // true -> false collapses
    rerender(<LiveSplitPreview {...baseProps} preview={makeSingleTxPreview()} />);
    expect(getToggle().getAttribute('aria-expanded')).toBe('false');

    // false -> true auto-expands again
    rerender(<LiveSplitPreview {...baseProps} preview={makeMultiTxPreview()} />);
    expect(getToggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Credit TX')).toBeTruthy();
  });
});

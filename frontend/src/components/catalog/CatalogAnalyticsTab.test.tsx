import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { api } from '../../api/client';
import { CatalogAnalyticsTab } from './CatalogAnalyticsTab';

afterEach(() => vi.restoreAllMocks());

describe('CatalogAnalyticsTab', () => {
  it('notes that Total Spend excludes receipt-wide discounts', async () => {
    vi.spyOn(api.analytics, 'getTagAnalytics').mockResolvedValue({
      total_spend: 10, total_purchases: 2, matching_item_count: 1, applied_tags: [], items: [],
    });

    render(<CatalogAnalyticsTab tags={[]} availableCategories={[]} />);

    const kpi = (await screen.findByText('€10.00')).parentElement!;
    expect(within(kpi).getByText('Total Spend')).toBeTruthy();
    expect(within(kpi).getByText('Excludes receipt-wide discounts')).toBeTruthy();
  });
});

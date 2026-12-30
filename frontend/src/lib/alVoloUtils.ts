import type { DealAnalysis, Product, ProductPriceSummary } from '../types';

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

export function isDealRating(
  rating: DealAnalysis['deal_rating'] | null | undefined
): boolean {
  return (
    rating === 'ALL_TIME_LOW' ||
    rating === 'GREAT_DEAL' ||
    rating === 'GOOD_DEAL'
  );
}

export function formatNormalizedUnitRate(
  unitPrice: number | null | undefined,
  unitLabel: string
): string | null {
  if (unitPrice == null || !Number.isFinite(unitPrice) || unitPrice < 0) {
    return null;
  }
  const suffix = unitLabel.replace(/^€/, '');
  return `€${unitPrice.toFixed(2)}${suffix}`;
}

function getSecondarySearchText(product: Product): string {
  const tags =
    product.effective_tags && product.effective_tags.length > 0
      ? product.effective_tags
      : product.tags;
  const parts: string[] = [];
  if (product.brand?.name) parts.push(product.brand.name);
  if (product.firefly_category_name) parts.push(product.firefly_category_name);
  if (product.barcode) parts.push(product.barcode);
  for (const tag of tags) parts.push(tag.name);
  for (const alias of product.aliases ?? []) parts.push(alias.raw_description);
  return normalizeSearchText(parts.join(' '));
}

function compareAlphabetical(a: Product, b: Product): number {
  const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  if (nameCmp !== 0) return nameCmp;
  return a.id - b.id;
}

export function filterAndRankAlVoloProducts(
  products: Product[],
  summariesByProductId: ReadonlyMap<number, ProductPriceSummary>,
  query: string,
  dealsOnly: boolean = false
): Product[] {
  const normalizedQuery = normalizeSearchText(query);
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  const matched: Array<{
    product: Product;
    rank: number;
    hasPrices: boolean;
    latestDate: string;
  }> = [];

  for (const product of products) {
    const summary = summariesByProductId.get(product.id);
    if (dealsOnly && !isDealRating(summary?.analysis?.deal_rating)) {
      continue;
    }

    const hasPrices = (summary?.record_count ?? 0) > 0;
    const latestDate = summary?.latest_recorded_date ?? '';

    if (tokens.length === 0) {
      matched.push({ product, rank: 0, hasPrices, latestDate });
      continue;
    }

    const normName = normalizeSearchText(product.name);
    const haystack = `${normName} ${getSecondarySearchText(product)}`;
    if (!tokens.every((token) => haystack.includes(token))) {
      continue;
    }

    let rank = 3;
    if (normName.startsWith(normalizedQuery)) {
      rank = 0;
    } else if (normName.includes(normalizedQuery)) {
      rank = 1;
    } else if (tokens.every((t) => normName.includes(t))) {
      rank = 2;
    }

    matched.push({ product, rank, hasPrices, latestDate });
  }

  matched.sort((a, b) => {
    if (tokens.length === 0) {
      if (a.hasPrices !== b.hasPrices) {
        return a.hasPrices ? -1 : 1;
      }
      if (a.hasPrices && b.hasPrices && a.latestDate !== b.latestDate) {
        return b.latestDate.localeCompare(a.latestDate);
      }
      return compareAlphabetical(a.product, b.product);
    }

    if (a.rank !== b.rank) {
      return a.rank - b.rank;
    }
    if (a.hasPrices !== b.hasPrices) {
      return a.hasPrices ? -1 : 1;
    }
    return compareAlphabetical(a.product, b.product);
  });

  return matched.map((entry) => entry.product);
}

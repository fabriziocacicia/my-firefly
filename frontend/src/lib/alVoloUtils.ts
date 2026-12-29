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

  const filtered = products.filter((product) => {
    if (dealsOnly) {
      const rating = summariesByProductId.get(product.id)?.analysis?.deal_rating;
      if (!isDealRating(rating)) {
        return false;
      }
    }
    if (tokens.length === 0) {
      return true;
    }
    const haystack = `${normalizeSearchText(product.name)} ${getSecondarySearchText(product)}`;
    return tokens.every((token) => haystack.includes(token));
  });

  if (tokens.length === 0) {
    return filtered.sort((a, b) => {
      const sa = summariesByProductId.get(a.id);
      const sb = summariesByProductId.get(b.id);
      const aHasPrices = (sa?.record_count ?? 0) > 0;
      const bHasPrices = (sb?.record_count ?? 0) > 0;
      if (aHasPrices !== bHasPrices) {
        return aHasPrices ? -1 : 1;
      }
      if (aHasPrices && bHasPrices) {
        const dateA = sa?.latest_recorded_date ?? '';
        const dateB = sb?.latest_recorded_date ?? '';
        if (dateA !== dateB) {
          return dateB.localeCompare(dateA);
        }
      }
      return compareAlphabetical(a, b);
    });
  }

  const getRank = (product: Product): number => {
    const normName = normalizeSearchText(product.name);
    if (normName.startsWith(normalizedQuery)) return 0;
    if (normName.includes(normalizedQuery)) return 1;
    if (tokens.every((t) => normName.includes(t))) return 2;
    return 3;
  };

  return filtered.sort((a, b) => {
    const rankDiff = getRank(a) - getRank(b);
    if (rankDiff !== 0) return rankDiff;

    const aHasPrices = (summariesByProductId.get(a.id)?.record_count ?? 0) > 0;
    const bHasPrices = (summariesByProductId.get(b.id)?.record_count ?? 0) > 0;
    if (aHasPrices !== bHasPrices) {
      return aHasPrices ? -1 : 1;
    }
    return compareAlphabetical(a, b);
  });
}

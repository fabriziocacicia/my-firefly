import { parseDecimalInput, parseMoneyInput } from '../../lib/decimalInput';
import {
  DraftReceiptItem,
  MeasureUnit,
  Product,
  ReceiptItemPayload,
  SaleMode,
  Tag,
  TagImplication,
} from '../../types';

export type PriceInputMode = 'unit' | 'total';

export const round2 = (v: number): number => Math.round(v * 100) / 100;
export const round4 = (v: number): number => Math.round(v * 10000) / 10000;

const MEASURE_UNITS = new Set<MeasureUnit>(['g', 'kg', 'ml', 'l', 'pcs']);

export function toMeasureUnit(raw?: string | null): MeasureUnit {
  const clean = (raw || '').trim().toLowerCase() as MeasureUnit;
  return MEASURE_UNITS.has(clean) ? clean : 'g';
}

export function formatPackagingLabel(
  saleMode: SaleMode | undefined,
  packCount: number | undefined,
  unitSize: number | undefined,
  packageSize: number,
  defaultUnit: string
): string {
  if (saleMode === 'loose_weight') {
    return `loose (${defaultUnit})`;
  }
  const count = packCount && packCount > 1 ? packCount : 1;
  const size = unitSize && unitSize > 0 ? unitSize : packageSize;
  if (count > 1) {
    return `${count}×${size} ${defaultUnit}`;
  }
  return `${size} ${defaultUnit}`;
}

export function formatProductBadge(product: Product): string {
  return formatPackagingLabel(
    product.sale_mode,
    product.pack_count,
    product.unit_size,
    product.package_size,
    product.default_unit
  );
}

function formatCleanNumber(val: number): string {
  if (Math.abs(val - Math.round(val)) < 1e-6) {
    return String(Math.round(val));
  }
  return Number(val.toFixed(4)).toString();
}

export function formatFireflyDescriptionPreview(params: {
  name: string;
  brandName?: string | null;
  saleMode: SaleMode;
  packCount: number;
  unitSize: number;
  defaultUnit: string;
}): string {
  const parts: string[] = [];
  const cleanName = params.name.trim();
  if (cleanName) parts.push(cleanName);
  const cleanBrand = params.brandName?.trim();
  if (cleanBrand) parts.push(cleanBrand);

  if (params.saleMode !== 'loose_weight') {
    const unit = (params.defaultUnit || 'pcs').trim();
    const count = Math.max(1, Math.round(params.packCount || 1));
    const size = params.unitSize > 0 ? params.unitSize : 1;
    if (unit === 'pcs') {
      parts.push(`x${formatCleanNumber(count * size)}`);
    } else {
      const token = `${formatCleanNumber(size)}${unit}`;
      parts.push(count > 1 ? `${count}x${token}` : token);
    }
  }
  return parts.join(' ');
}

export function computePriceFromInput(
  priceMode: PriceInputMode,
  rawPrice: string,
  qty: number
): { paidPrice: number; totalPrice?: number; lineTotal: number } | null {
  const parsed = parseMoneyInput(rawPrice);
  if (parsed === null || qty <= 0) return null;
  if (priceMode === 'total') {
    const unitPrice = round4(parsed / qty);
    return {
      paidPrice: unitPrice,
      totalPrice: round2(parsed),
      lineTotal: round2(parsed),
    };
  }
  return {
    paidPrice: parsed,
    totalPrice: undefined,
    lineTotal: round2(qty * parsed),
  };
}

export function getEffectivePriceInputMode(
  saleMode: SaleMode | undefined,
  chosenMode: PriceInputMode
): PriceInputMode {
  return saleMode === 'loose_weight' ? 'total' : chosenMode;
}

export function parseReceiptLineInputs(
  saleMode: SaleMode | undefined,
  priceMode: PriceInputMode,
  qty: string,
  priceValue: string,
  regularPrice: string
) {
  const quantity = parseDecimalInput(qty);
  const parsedQty = quantity !== null && quantity >= 0.001 &&
    (saleMode === 'loose_weight' || Number.isInteger(quantity)) ? quantity : null;
  const mode = getEffectivePriceInputMode(saleMode, priceMode);
  const computed = parsedQty === null ? null : computePriceFromInput(mode, priceValue, parsedQty);
  const parsedReg = regularPrice === '' ? undefined : parseMoneyInput(regularPrice);
  return {
    parsedQty,
    parsedReg,
    computed,
    priceInvalid: priceValue !== '' && computed === null && parseMoneyInput(priceValue) === null,
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function getEditablePaidPrice(
  item: Pick<DraftReceiptItem, 'sale_mode' | 'paid_price' | 'total_price' | 'line_total'>
): number {
  if (item.sale_mode === 'loose_weight') {
    if (isFiniteNumber(item.total_price)) return round2(item.total_price);
    return isFiniteNumber(item.line_total) ? round2(item.line_total) : 0;
  }
  return item.paid_price;
}

export function formatPassiveUnitRate(
  lineTotal: number,
  quantity: number,
  unit: MeasureUnit
): string | null {
  if (
    !Number.isFinite(lineTotal) ||
    !Number.isFinite(quantity) ||
    lineTotal <= 0 ||
    quantity <= 0
  ) {
    return null;
  }
  if (unit === 'g' || unit === 'ml') {
    const baseUnit = unit === 'g' ? 'kg' : 'L';
    return `€${(lineTotal / (quantity / 1000)).toFixed(2)}/${baseUnit}`;
  }
  const label = unit === 'l' ? 'L' : unit === 'pcs' ? 'pc' : unit;
  return `€${(lineTotal / quantity).toFixed(2)}/${label}`;
}

export function computeDiscountFlag(params: {
  saleMode?: SaleMode;
  paidUnitPrice: number;
  lineTotal: number;
  regularPrice?: number;
  explicitDiscount: boolean;
}): boolean {
  if (params.explicitDiscount) return true;
  if (params.regularPrice === undefined) return false;
  if (params.saleMode === 'loose_weight') {
    return round2(params.lineTotal) < round2(params.regularPrice);
  }
  return params.paidUnitPrice < params.regularPrice;
}

export function normalizeDraftItem(item: DraftReceiptItem): DraftReceiptItem {
  if (item.sale_mode !== 'loose_weight') {
    return item;
  }
  const resolvedTotal = getEditablePaidPrice(item);
  const derivedPaid = item.quantity > 0 ? round4(resolvedTotal / item.quantity) : item.paid_price;
  return {
    ...item,
    total_price: resolvedTotal,
    line_total: resolvedTotal,
    paid_price: derivedPaid,
  };
}

export function applyDraftItemUpdate(
  existing: DraftReceiptItem,
  updates: Partial<Omit<DraftReceiptItem, 'temp_id' | 'line_total'>>
): DraftReceiptItem {
  const merged = { ...existing, ...updates };
  const priceOrRegChanged =
    'regular_price' in updates ||
    'total_price' in updates ||
    'paid_price' in updates ||
    'quantity' in updates;

  let nextItem: DraftReceiptItem;
  if (merged.sale_mode === 'loose_weight') {
    const resolvedTotal = isFiniteNumber(updates.total_price)
      ? round2(updates.total_price)
      : getEditablePaidPrice(existing);
    const derivedPaid =
      merged.quantity > 0 ? round4(resolvedTotal / merged.quantity) : merged.paid_price;
    nextItem = {
      ...merged,
      total_price: resolvedTotal,
      line_total: resolvedTotal,
      paid_price: derivedPaid,
    };
  } else {
    if (
      ('quantity' in updates || 'paid_price' in updates) &&
      updates.total_price === undefined
    ) {
      merged.total_price = undefined;
    }
    const lineTotal =
      merged.total_price !== undefined
        ? round2(merged.total_price)
        : round2(merged.quantity * merged.paid_price);
    nextItem = {
      ...merged,
      line_total: lineTotal,
    };
  }

  if (!('is_discount' in updates) && priceOrRegChanged) {
    if (isFiniteNumber(nextItem.regular_price)) {
      nextItem.is_discount = computeDiscountFlag({
        saleMode: nextItem.sale_mode,
        paidUnitPrice: nextItem.paid_price,
        lineTotal: nextItem.line_total,
        regularPrice: nextItem.regular_price,
        explicitDiscount: false,
      });
    } else if ('regular_price' in updates) {
      nextItem.is_discount = false;
    }
  }

  return nextItem;
}

export function toReceiptItemPayload(item: DraftReceiptItem): ReceiptItemPayload {
  if (item.sale_mode === 'loose_weight') {
    return {
      product_id: item.product_id,
      quantity: item.quantity,
      unit: item.unit,
      package_size: item.package_size,
      paid_price: undefined,
      total_price: getEditablePaidPrice(item),
      regular_price: undefined,
      regular_total_price: item.regular_price,
      is_discount: item.is_discount,
    };
  }
  return {
    product_id: item.product_id,
    quantity: item.quantity,
    unit: item.unit,
    package_size: item.package_size,
    paid_price: item.total_price !== undefined ? undefined : item.paid_price,
    total_price: item.total_price,
    regular_price: item.regular_price,
    is_discount: item.is_discount,
  };
}

function buildImplicationMapLocal(implications: TagImplication[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (const imp of implications) {
    const list = map.get(imp.child_tag_id) || [];
    list.push(imp.parent_tag_id);
    map.set(imp.child_tag_id, list);
  }
  return map;
}

export function expandTagIdsLocal(
  directTagIds: number[],
  implications: TagImplication[]
): Set<number> {
  const map = buildImplicationMapLocal(implications);
  const expanded = new Set<number>();
  const stack = [...directTagIds];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (expanded.has(curr)) continue;
    expanded.add(curr);
    const parents = map.get(curr) || [];
    for (const p of parents) stack.push(p);
  }
  return expanded;
}

export function pruneRedundantAncestorTagIds(
  tagIds: number[],
  implications: TagImplication[]
): number[] {
  const ordered = Array.from(new Set(tagIds));
  if (ordered.length <= 1 || implications.length === 0) {
    return ordered;
  }
  const map = buildImplicationMapLocal(implications);
  const redundantAncestors = new Set<number>();

  for (const tid of ordered) {
    const stack = [...(map.get(tid) || [])];
    const visited = new Set<number>();
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (visited.has(curr) || curr === tid) continue;
      visited.add(curr);
      redundantAncestors.add(curr);
      const parents = map.get(curr) || [];
      for (const p of parents) stack.push(p);
    }
  }

  return ordered.filter(id => !redundantAncestors.has(id));
}

export function getImpliedParentSources(
  directTagIds: number[],
  allTags: Tag[],
  implications: TagImplication[]
): Map<number, Tag[]> {
  const map = buildImplicationMapLocal(implications);
  const byId = new Map(allTags.map(t => [t.id, t]));
  const directSet = new Set(directTagIds);
  const sourcesByParent = new Map<number, Map<number, Tag>>();

  for (const childId of directTagIds) {
    const childTag = byId.get(childId);
    if (!childTag) continue;
    const stack = [...(map.get(childId) || [])];
    const visited = new Set<number>();
    while (stack.length > 0) {
      const ancId = stack.pop()!;
      if (visited.has(ancId) || ancId === childId) continue;
      visited.add(ancId);
      if (!directSet.has(ancId)) {
        const entry = sourcesByParent.get(ancId) || new Map<number, Tag>();
        entry.set(childId, childTag);
        sourcesByParent.set(ancId, entry);
      }
      for (const p of map.get(ancId) || []) stack.push(p);
    }
  }

  const result = new Map<number, Tag[]>();
  for (const [parentId, sourceMap] of sourcesByParent.entries()) {
    const sorted = Array.from(sourceMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    result.set(parentId, sorted);
  }
  return result;
}

export function getEffectiveTagsForIds(
  directTagIds: number[],
  allTags: Tag[],
  implications: TagImplication[]
): { direct: Tag[]; implied: Tag[] } {
  const expandedIds = expandTagIdsLocal(directTagIds, implications);
  const directSet = new Set(directTagIds);
  const byId = new Map(allTags.map(t => [t.id, t]));
  const direct = directTagIds.map(id => byId.get(id)).filter((t): t is Tag => Boolean(t));
  const implied: Tag[] = [];
  for (const id of expandedIds) {
    if (!directSet.has(id)) {
      const t = byId.get(id);
      if (t) implied.push(t);
    }
  }
  implied.sort((a, b) => a.name.localeCompare(b.name));
  return { direct, implied };
}

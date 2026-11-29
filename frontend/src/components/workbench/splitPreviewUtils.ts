import { DraftReceiptItem, PaymentMode } from '../../types';

export interface SplitPreviewInput {
  items: DraftReceiptItem[];
  calculatedSum: number;
  paymentMode: PaymentMode;
  voucherCount: number;
  voucherUnitValue: number;
}

export interface SplitPreviewResult {
  paymentMode: PaymentMode;
  singleSplits: number;
  voucherSplits: number;
  cardSplits: number;
  hasMultiSplitTx: boolean;
}

function expandBillableUnitWeights(items: DraftReceiptItem[]): number[] {
  const weights: number[] = [];
  for (const item of items) {
    if (item.line_total <= 0) continue;
    const totalCents = Math.max(1, Math.round(item.line_total * 100));
    const saleMode = item.sale_mode ?? 'packaged';
    if (saleMode === 'loose_weight') {
      weights.push(totalCents);
      continue;
    }

    const packQty = Math.max(1, Math.round(item.quantity));
    const baseCents = Math.floor(totalCents / packQty);
    const remainder = totalCents % packQty;
    for (let idx = 0; idx < packQty; idx++) {
      weights.push(Math.max(1, baseCents + (idx < remainder ? 1 : 0)));
    }
  }
  return weights;
}

function allocateWeightedCents(weights: number[], targetCents: number): number[] {
  const count = weights.length;
  if (count === 0) return [];
  if (targetCents < count) return weights;

  const distributable = targetCents - count;
  const safeWeights = weights.map(w => Math.max(1, w));
  const totalWeight = safeWeights.reduce((sum, w) => sum + w, 0);

  const quotients = safeWeights.map(w => Math.floor((distributable * w) / totalWeight));
  const remainders = safeWeights.map(w => (distributable * w) % totalWeight);
  const shortfall = distributable - quotients.reduce((sum, q) => sum + q, 0);

  const order = Array.from({ length: count }, (_, idx) => idx).sort(
    (a, b) => remainders[b] - remainders[a] || safeWeights[b] - safeWeights[a] || a - b
  );
  for (let i = 0; i < shortfall; i++) {
    quotients[order[i]] += 1;
  }

  return quotients.map(q => 1 + q);
}

/**
 * Mirrors backend split expansion and voucher boundary partitioning so the workbench
 * shows the Transaction Group Name field strictly when >= 1 Firefly transaction has >= 2 splits.
 */
export function computeSplitPreview(input: SplitPreviewInput): SplitPreviewResult {
  const unitWeights = expandBillableUnitWeights(input.items);
  if (unitWeights.length === 0) {
    return {
      paymentMode: input.paymentMode,
      singleSplits: 0,
      voucherSplits: 0,
      cardSplits: 0,
      hasMultiSplitTx: false,
    };
  }

  if (input.paymentMode === 'single') {
    const singleSplits = unitWeights.length;
    return {
      paymentMode: 'single',
      singleSplits,
      voucherSplits: 0,
      cardSplits: 0,
      hasMultiSplitTx: singleSplits >= 2,
    };
  }

  const targetCents = Math.round(Math.max(0, input.calculatedSum) * 100);
  const allocatedCents = allocateWeightedCents(unitWeights, targetCents);
  const unitCents = Math.round(Math.max(0, input.voucherUnitValue) * 100);
  const voucherCents = Math.max(0, input.voucherCount) * unitCents;
  const cardRemainderCents = Math.max(0, targetCents - voucherCents);

  if (cardRemainderCents <= 0) {
    const voucherSplits = allocatedCents.length;
    return {
      paymentMode: 'split_vouchers',
      singleSplits: 0,
      voucherSplits,
      cardSplits: 0,
      hasMultiSplitTx: voucherSplits >= 2,
    };
  }

  if (voucherCents <= 0) {
    const cardSplits = allocatedCents.length;
    return {
      paymentMode: 'split_vouchers',
      singleSplits: 0,
      voucherSplits: 0,
      cardSplits,
      hasMultiSplitTx: cardSplits >= 2,
    };
  }

  let cumulative = 0;
  let crossed = false;
  let voucherSplits = 0;
  let cardSplits = 0;

  for (const splitCents of allocatedCents) {
    if (crossed) {
      cardSplits += 1;
      continue;
    }

    if (cumulative + splitCents < voucherCents) {
      voucherSplits += 1;
      cumulative += splitCents;
    } else if (cumulative + splitCents === voucherCents) {
      voucherSplits += 1;
      cumulative += splitCents;
      crossed = true;
    } else {
      voucherSplits += 1;
      cardSplits += 1;
      cumulative = voucherCents;
      crossed = true;
    }
  }

  return {
    paymentMode: 'split_vouchers',
    singleSplits: 0,
    voucherSplits,
    cardSplits,
    hasMultiSplitTx: voucherSplits >= 2 || cardSplits >= 2,
  };
}

export function buildDefaultGroupTitle(storeName: string, purchaseDate: string): string {
  const cleanStore = storeName.trim();
  const cleanDate = purchaseDate.trim();
  if (!cleanStore) return '';
  return cleanDate ? `${cleanStore} - ${cleanDate}` : cleanStore;
}

export function describeGroupTitleTargets(preview: SplitPreviewResult): string {
  if (preview.paymentMode === 'single') {
    return `Applies to grouped transaction (${preview.singleSplits} splits)`;
  }

  const { voucherSplits, cardSplits } = preview;
  if (cardSplits === 0) {
    return `Applies to Voucher transaction (${voucherSplits} splits)`;
  }
  if (voucherSplits === 0) {
    return `Applies to Card transaction (${cardSplits} splits)`;
  }
  if (voucherSplits >= 2 && cardSplits >= 2) {
    return `Applies to Voucher (${voucherSplits} splits) & Card (${cardSplits} splits)`;
  }
  if (voucherSplits >= 2) {
    return `Applies to Voucher (${voucherSplits} splits) • Card (1 split keeps item name)`;
  }
  return `Applies to Card (${cardSplits} splits) • Voucher (1 split keeps item name)`;
}

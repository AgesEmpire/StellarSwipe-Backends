import { BadRequestException } from '@nestjs/common';

/**
 * Supported tax-lot disposal methods used to select which open lots are
 * consumed when a position is sold.
 *
 * - FIFO: first-in, first-out (oldest lot first)
 * - LIFO: last-in, first-out (newest lot first)
 * - HIFO: highest-in, first-out (highest unit cost first)
 * - LOFO: lowest-in, first-out (lowest unit cost first)
 */
export const TAX_LOT_DISPOSAL_METHODS = [
  'FIFO',
  'LIFO',
  'HIFO',
  'LOFO',
] as const;

export type TaxLotDisposalMethod = (typeof TAX_LOT_DISPOSAL_METHODS)[number];

export const DEFAULT_TAX_LOT_DISPOSAL_METHOD: TaxLotDisposalMethod = 'FIFO';

export interface TaxLot {
  /** Monotonic sequence number assigned when the lot was opened. */
  sequence: number;
  quantity: number;
  /** Total remaining cost basis for the lot. */
  costBasis: number;
}

export interface TaxLotConsumption {
  lot: TaxLot;
  quantity: number;
  costBasis: number;
}

export interface TaxLotDisposalResult {
  consumed: TaxLotConsumption[];
  consumedQuantity: number;
  consumedCostBasis: number;
  /** Quantity that could not be matched against any open lot. */
  unmatchedQuantity: number;
}

export function isTaxLotDisposalMethod(
  value: unknown,
): value is TaxLotDisposalMethod {
  return (
    typeof value === 'string' &&
    (TAX_LOT_DISPOSAL_METHODS as readonly string[]).includes(value)
  );
}

export function assertTaxLotDisposalMethod(
  value: unknown,
): TaxLotDisposalMethod {
  if (!isTaxLotDisposalMethod(value)) {
    throw new BadRequestException(
      `Unsupported tax-lot disposal method: ${String(value)}`,
    );
  }
  return value;
}

function unitCost(lot: TaxLot): number {
  return lot.quantity > 0 ? lot.costBasis / lot.quantity : 0;
}

/**
 * Returns the lots in the order they must be consumed for the given method.
 * Ordering is fully deterministic: ties are broken by lot sequence so the same
 * inputs and method always produce the same selection.
 */
export function orderLotsForDisposal(
  lots: readonly TaxLot[],
  method: TaxLotDisposalMethod,
): TaxLot[] {
  assertTaxLotDisposalMethod(method);
  const ordered = [...lots];
  switch (method) {
    case 'FIFO':
      return ordered.sort((a, b) => a.sequence - b.sequence);
    case 'LIFO':
      return ordered.sort((a, b) => b.sequence - a.sequence);
    case 'HIFO':
      return ordered.sort(
        (a, b) => unitCost(b) - unitCost(a) || a.sequence - b.sequence,
      );
    case 'LOFO':
      return ordered.sort(
        (a, b) => unitCost(a) - unitCost(b) || a.sequence - b.sequence,
      );
  }
}

/**
 * Consumes `quantity` from the supplied lots according to `method`.
 * The lots are mutated in place (remaining quantity and cost basis are
 * reduced) and the consumed slices are returned. Lots that are fully consumed
 * are removed from the array. Any quantity that cannot be matched is reported
 * as `unmatchedQuantity` rather than silently ignored.
 */
export function disposeTaxLots(
  lots: TaxLot[],
  quantity: number,
  method: TaxLotDisposalMethod,
): TaxLotDisposalResult {
  assertTaxLotDisposalMethod(method);
  if (!Number.isFinite(quantity) || quantity < 0) {
    throw new BadRequestException('Disposal quantity must be non-negative');
  }

  const ordered = orderLotsForDisposal(lots, method);
  const consumed: TaxLotConsumption[] = [];
  let remaining = quantity;
  let consumedCostBasis = 0;

  for (const lot of ordered) {
    if (remaining <= 0) {
      break;
    }
    if (lot.quantity <= 0) {
      continue;
    }
    const take = Math.min(lot.quantity, remaining);
    const cost = take * unitCost(lot);
    consumed.push({ lot, quantity: take, costBasis: cost });
    consumedCostBasis += cost;
    lot.quantity -= take;
    lot.costBasis -= cost;
    remaining -= take;
  }

  // Drop exhausted lots while preserving the caller's array identity.
  for (let i = lots.length - 1; i >= 0; i -= 1) {
    if (lots[i].quantity <= 1e-12) {
      lots.splice(i, 1);
    }
  }

  return {
    consumed,
    consumedQuantity: quantity - remaining,
    consumedCostBasis,
    unmatchedQuantity: remaining,
  };
}

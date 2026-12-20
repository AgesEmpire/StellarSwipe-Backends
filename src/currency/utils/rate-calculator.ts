/**
 * Convert an amount using a known exchange rate.
 */
export function convertAmount(amount: number, rate: number): number {
  return parseFloat((amount * rate).toFixed(10));
}

/**
 * A single hop in a currency conversion path.
 */
export interface ConversionHop {
  from: string;
  to: string;
  rate: number;
}

/**
 * Full audit trail for a currency conversion, including multi-hop paths.
 */
export interface ConversionPath {
  from: string;
  to: string;
  /** Ordered hops applied to reach `to` from `from`. Empty for identity. */
  hops: ConversionHop[];
  /** Product of all hop rates, quantized to CONVERSION_PRECISION. */
  effectiveRate: number;
  /** Amount after conversion, quantized to CONVERSION_PRECISION. */
  result: number;
  /** True when no path could be resolved between `from` and `to`. */
  unavailable: boolean;
}

/** Decimal places used when quantizing conversion rates and results. */
export const CONVERSION_PRECISION = 10;

/** Maximum number of hops allowed when resolving a conversion path. */
export const MAX_CONVERSION_HOPS = 4;

/**
 * Quantize a numeric value to a fixed number of decimal places.
 */
export function quantizeConversion(value: number, precision: number = CONVERSION_PRECISION): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const factor = Math.pow(10, precision);
  return Math.round(value * factor) / factor;
}

/**
 * Build a conversion path from an ordered list of hops. The effective rate is
 * the product of the hop rates, so the displayed total is reproducible from
 * the returned rates within CONVERSION_PRECISION.
 */
export function buildConversionPath(
  amount: number,
  from: string,
  to: string,
  hops: ConversionHop[],
): ConversionPath {
  const effectiveRate = quantizeConversion(
    hops.reduce((acc, hop) => acc * hop.rate, 1),
  );
  return {
    from,
    to,
    hops,
    effectiveRate,
    result: quantizeConversion(amount * effectiveRate),
    unavailable: false,
  };
}

/**
 * Marker returned when no conversion path exists between two currencies.
 */
export function unavailableConversionPath(
  amount: number,
  from: string,
  to: string,
): ConversionPath {
  return {
    from,
    to,
    hops: [],
    effectiveRate: 0,
    result: 0,
    unavailable: true,
  };
}

/**
 * Resolve a conversion path over a directed rate graph using breadth-first
 * search, so the shortest (fewest-hop) path is returned. Direct pairs are
 * preferred; multi-hop paths are discovered up to MAX_CONVERSION_HOPS.
 *
 * `edges` maps a base currency to its available quote rates, e.g.
 * `{ USD: { EUR: 0.9 }, EUR: { GBP: 0.85 } }`.
 */
export function resolveConversionPath(
  amount: number,
  from: string,
  to: string,
  edges: Record<string, Record<string, number>>,
  maxHops: number = MAX_CONVERSION_HOPS,
): ConversionPath {
  if (from === to) {
    return buildConversionPath(amount, from, to, []);
  }

  const queue: { currency: string; hops: ConversionHop[] }[] = [
    { currency: from, hops: [] },
  ];
  const visited = new Set<string>([from]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.hops.length >= maxHops) {
      continue;
    }
    const neighbours = edges[current.currency] ?? {};
    for (const [next, rate] of Object.entries(neighbours)) {
      if (!Number.isFinite(rate) || rate <= 0) {
        continue;
      }
      const hops = [...current.hops, { from: current.currency, to: next, rate }];
      if (next === to) {
        return buildConversionPath(amount, from, to, hops);
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push({ currency: next, hops });
      }
    }
  }

  return unavailableConversionPath(amount, from, to);
}

/**
 * Calculate P&L in a target currency.
 */
export function calculatePnl(
  entryPrice: number,
  currentPrice: number,
  quantity: number,
  rate: number,
): { pnl: number; pnlPercent: number } {
  const pnlBase = (currentPrice - entryPrice) * quantity;
  const pnl = convertAmount(pnlBase, rate);
  const pnlPercent = entryPrice !== 0 ? ((currentPrice - entryPrice) / entryPrice) * 100 : 0;
  return { pnl, pnlPercent: parseFloat(pnlPercent.toFixed(4)) };
}

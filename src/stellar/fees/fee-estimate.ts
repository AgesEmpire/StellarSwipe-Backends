/**
 * #1611 — Pure fee-estimation logic. Kept free of Nest/Horizon dependencies
 * so stale-data and operation-count behaviour can be tested directly.
 */

/** Stellar's protocol minimum fee per operation, in stroops. */
export const MIN_BASE_FEE_STROOPS = 100n;

/** A transaction may carry at most 100 operations. */
export const MAX_OPERATIONS_PER_TRANSACTION = 100;

export const STROOPS_PER_XLM = 10_000_000n;

export type FeePriority = 'low' | 'medium' | 'high';

/**
 * - fresh: computed from fee stats within the configured max age.
 * - stale: computed, but the source ledger is older than the max age (or its
 *   close time is unknown); use with care and consider retrying.
 * - unavailable: fee stats could not be read; no fee figures are returned.
 */
export type FeeEstimateStatus = 'fresh' | 'stale' | 'unavailable';

/** Fee-charged percentiles used for each priority. */
export const PRIORITY_PERCENTILE: Record<FeePriority, keyof FeeDistribution> = {
  low: 'p10',
  medium: 'p50',
  high: 'p90',
};

export interface FeeDistribution {
  min: string;
  mode: string;
  p10: string;
  p50: string;
  p90: string;
  max: string;
  [percentile: string]: string;
}

/** The subset of Horizon's /fee_stats response the estimator relies on. */
export interface FeeStatsSnapshot {
  last_ledger: string;
  last_ledger_base_fee: string;
  ledger_capacity_usage: string;
  fee_charged: FeeDistribution;
}

export interface FeeEstimateInput {
  network: string;
  operationCount: number;
  priority: FeePriority;
  /** Null when fee stats could not be fetched. */
  feeStats: FeeStatsSnapshot | null;
  /** Close time of the ledger the fee stats describe (ISO-8601), if known. */
  sourceTimestamp: string | null;
  maxAgeSeconds: number;
  now: Date;
}

export interface FeeEstimate {
  /** Always `estimate`: this is never the fee the network finally charged. */
  kind: 'estimate';
  status: FeeEstimateStatus;
  network: string;
  operationCount: number;
  priority: FeePriority;
  /** Unit of every `*Fee` amount below. */
  feeUnit: 'stroops';
  /** Suggested per-operation fee bid. */
  perOperationFee: string | null;
  /** Suggested transaction fee bid: perOperationFee × operationCount. */
  totalFee: string | null;
  /** totalFee expressed in XLM, for display only. */
  totalFeeXlm: string | null;
  /** Network base fee of the source ledger. */
  baseFee: string | null;
  /**
   * The fee actually charged is only known once the transaction is included
   * in a ledger (Horizon `fee_charged`); it can be lower than the bid but
   * never higher. Always null on an estimate.
   */
  finalNetworkFee: null;
  /** Ledger the fee stats describe. */
  sourceLedger: number | null;
  /** Close time of the source ledger. */
  sourceTimestamp: string | null;
  /** Seconds between the source ledger close and `estimatedAt`. */
  sourceAgeSeconds: number | null;
  maxAgeSeconds: number;
  /** Source ledger capacity usage (0–1); high values mean surge pricing. */
  ledgerCapacityUsage: number | null;
  estimatedAt: string;
}

export class InvalidOperationCountError extends Error {
  constructor(operationCount: number) {
    super(
      `operationCount must be an integer between 1 and ${MAX_OPERATIONS_PER_TRANSACTION} (got ${operationCount})`,
    );
    this.name = 'InvalidOperationCountError';
  }
}

export function isValidOperationCount(operationCount: number): boolean {
  return (
    Number.isInteger(operationCount) &&
    operationCount >= 1 &&
    operationCount <= MAX_OPERATIONS_PER_TRANSACTION
  );
}

function parseStroops(value: string | undefined): bigint | null {
  if (value === undefined || value === null || !/^\d+$/.test(String(value).trim())) {
    return null;
  }
  return BigInt(String(value).trim());
}

function maxBigInt(...values: (bigint | null)[]): bigint {
  return values.reduce<bigint>((acc, v) => (v !== null && v > acc ? v : acc), 0n);
}

export function stroopsToXlm(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${whole}.${fraction}`;
}

/**
 * Seconds between `sourceTimestamp` and `now`, or null when the timestamp is
 * missing or unparseable. Future timestamps (clock skew) count as age 0.
 */
export function sourceAgeSeconds(sourceTimestamp: string | null, now: Date): number | null {
  if (!sourceTimestamp) return null;
  const sourceMs = Date.parse(sourceTimestamp);
  if (Number.isNaN(sourceMs)) return null;
  return Math.max(0, Math.floor((now.getTime() - sourceMs) / 1000));
}

/**
 * Builds a fee estimate for `operationCount` operations at `priority`.
 *
 * The per-operation bid is the fee-charged percentile for the priority,
 * floored at the source ledger's base fee and the protocol minimum, so a
 * thin or partial distribution can never produce a bid the network rejects.
 */
export function estimateFee(input: FeeEstimateInput): FeeEstimate {
  if (!isValidOperationCount(input.operationCount)) {
    throw new InvalidOperationCountError(input.operationCount);
  }

  const age = sourceAgeSeconds(input.sourceTimestamp, input.now);
  const base: FeeEstimate = {
    kind: 'estimate',
    status: 'unavailable',
    network: input.network,
    operationCount: input.operationCount,
    priority: input.priority,
    feeUnit: 'stroops',
    perOperationFee: null,
    totalFee: null,
    totalFeeXlm: null,
    baseFee: null,
    finalNetworkFee: null,
    sourceLedger: null,
    sourceTimestamp: input.sourceTimestamp,
    sourceAgeSeconds: age,
    maxAgeSeconds: input.maxAgeSeconds,
    ledgerCapacityUsage: null,
    estimatedAt: input.now.toISOString(),
  };

  const stats = input.feeStats;
  if (!stats) {
    return base;
  }

  const baseFee = maxBigInt(parseStroops(stats.last_ledger_base_fee), MIN_BASE_FEE_STROOPS);
  const percentile = parseStroops(stats.fee_charged?.[PRIORITY_PERCENTILE[input.priority]]);
  const perOperation = maxBigInt(percentile, baseFee);
  const total = perOperation * BigInt(input.operationCount);

  const ledger = Number(stats.last_ledger);
  const capacity = Number(stats.ledger_capacity_usage);
  const stale = age === null || age > input.maxAgeSeconds;

  return {
    ...base,
    status: stale ? 'stale' : 'fresh',
    perOperationFee: perOperation.toString(),
    totalFee: total.toString(),
    totalFeeXlm: stroopsToXlm(total),
    baseFee: baseFee.toString(),
    sourceLedger: Number.isInteger(ledger) && ledger > 0 ? ledger : null,
    ledgerCapacityUsage: Number.isFinite(capacity) ? capacity : null,
  };
}

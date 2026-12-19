/**
 * Finality-aware settlement status for submitted Stellar transactions (#1612).
 *
 * Progress is monotonic: submitted → included → final. A transaction that
 * the network reports as unsuccessful moves to `failed`, but only from
 * `submitted`: once the network has confirmed inclusion of a successful
 * transaction, nothing observed later (a lookup error, a 404 from a lagging
 * Horizon node, a timeout) can move it back.
 */

export enum SettlementState {
  /** Hash known and submitted; not yet observed in a closed ledger. */
  SUBMITTED = 'submitted',
  /** Observed as successful in a closed ledger; finality policy not yet met. */
  INCLUDED = 'included',
  /** Included and the finality policy is satisfied. Terminal. */
  FINAL = 'final',
  /** The network reports the transaction as unsuccessful. Terminal. */
  FAILED = 'failed',
}

/** Outcome of the most recent lookup, exposed so clients can see staleness. */
export enum SettlementCheckOutcome {
  FOUND = 'found',
  NOT_FOUND = 'not_found',
  LOOKUP_FAILED = 'lookup_failed',
}

export interface FinalityPolicy {
  /**
   * Closed ledgers, counting the inclusion ledger itself, required before an
   * included transaction is reported as final. 1 means "final on inclusion".
   */
  requiredLedgerConfirmations: number;
}

export const DEFAULT_FINALITY_LEDGER_CONFIRMATIONS = 2;
export const MAX_FINALITY_LEDGER_CONFIRMATIONS = 100;

/** Reads the policy from a raw config value, falling back to the default. */
export function resolveFinalityPolicy(raw: unknown): FinalityPolicy {
  const n = typeof raw === 'number' ? raw : Number(raw);
  const valid =
    Number.isInteger(n) && n >= 1 && n <= MAX_FINALITY_LEDGER_CONFIRMATIONS;
  return {
    requiredLedgerConfirmations: valid ? n : DEFAULT_FINALITY_LEDGER_CONFIRMATIONS,
  };
}

/** What a single network lookup observed. */
export type LedgerObservation =
  | { kind: 'found'; successful: boolean; ledger: number; latestLedger: number; closedAt?: Date }
  | { kind: 'not_found' }
  | { kind: 'lookup_failed'; errorCode: string };

/** The persisted settlement fields the merge reads and writes. */
export interface SettlementSnapshot {
  state: SettlementState;
  ledger?: number | null;
  latestLedgerSeen?: number | null;
  includedAt?: Date | null;
  finalizedAt?: Date | null;
  failedAt?: Date | null;
  lastCheckedAt?: Date | null;
  lastCheckOutcome?: SettlementCheckOutcome | null;
  lastCheckErrorCode?: string | null;
}

const PROGRESS_RANK: Record<SettlementState, number> = {
  [SettlementState.SUBMITTED]: 0,
  [SettlementState.INCLUDED]: 1,
  [SettlementState.FINAL]: 2,
  [SettlementState.FAILED]: 2,
};

export function isTerminalSettlementState(state: SettlementState): boolean {
  return state === SettlementState.FINAL || state === SettlementState.FAILED;
}

/** Closed ledgers on top of (and including) the inclusion ledger. */
export function ledgerConfirmations(
  ledger: number | null | undefined,
  latestLedger: number | null | undefined,
): number {
  if (!ledger || !latestLedger || latestLedger < ledger) return 0;
  return latestLedger - ledger + 1;
}

/**
 * Applies one observation to the current snapshot and returns the next one.
 * Pure and idempotent: merging the same observation twice, or merging an
 * older observation after a newer one, never lowers the state.
 */
export function applyObservation(
  current: SettlementSnapshot,
  observation: LedgerObservation,
  policy: FinalityPolicy,
  checkedAt: Date,
): SettlementSnapshot {
  const next: SettlementSnapshot = {
    ...current,
    lastCheckedAt: checkedAt,
    lastCheckOutcome: toCheckOutcome(observation),
    lastCheckErrorCode:
      observation.kind === 'lookup_failed' ? observation.errorCode : null,
  };

  // Lookup failures and "not found" carry no settlement information: record
  // the check, keep everything else. This is what prevents a confirmed
  // transaction from being downgraded when Horizon is unreachable or lagging.
  if (observation.kind !== 'found') return next;

  if (!observation.successful) {
    if (current.state === SettlementState.SUBMITTED) {
      next.state = SettlementState.FAILED;
      next.ledger = observation.ledger;
      next.failedAt = current.failedAt ?? observation.closedAt ?? checkedAt;
    }
    return next;
  }

  if (current.state === SettlementState.FAILED) return next;

  // Keep the first inclusion ledger we saw; a different value from a later
  // read must not rewrite history.
  const ledger = current.ledger ?? observation.ledger;
  next.ledger = ledger;
  next.latestLedgerSeen = Math.max(
    current.latestLedgerSeen ?? 0,
    observation.latestLedger,
  );
  next.includedAt = current.includedAt ?? observation.closedAt ?? checkedAt;

  const confirmations = ledgerConfirmations(ledger, next.latestLedgerSeen);
  const observed =
    confirmations >= policy.requiredLedgerConfirmations
      ? SettlementState.FINAL
      : SettlementState.INCLUDED;

  if (PROGRESS_RANK[observed] > PROGRESS_RANK[current.state]) {
    next.state = observed;
  }
  if (next.state === SettlementState.FINAL) {
    next.finalizedAt = current.finalizedAt ?? checkedAt;
  }
  return next;
}

function toCheckOutcome(observation: LedgerObservation): SettlementCheckOutcome {
  switch (observation.kind) {
    case 'found':
      return SettlementCheckOutcome.FOUND;
    case 'not_found':
      return SettlementCheckOutcome.NOT_FOUND;
    case 'lookup_failed':
      return SettlementCheckOutcome.LOOKUP_FAILED;
  }
}

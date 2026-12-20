import { ConflictException } from '@nestjs/common';
import { TradeStatus } from './trade.entity';

/**
 * Explicit, documented state machine for trade execution (#1609).
 *
 * States
 * -------
 * - PENDING    : intent accepted, not yet submitted to the network.
 * - EXECUTING  : submitted / in-flight on Soroban or SDEX.
 * - CONFIRMED  : included in the ledger (may still settle).
 * - SETTLED    : fully settled on SDEX (terminal).
 * - COMPLETED  : legacy alias of SETTLED (terminal).
 * - FAILED     : execution failed; may be retried back to PENDING.
 * - CANCELLED  : cancelled before execution (terminal).
 *
 * Terminal states (SETTLED, COMPLETED, CANCELLED) have no outgoing edges.
 * FAILED is intentionally re-enterable via PENDING so the DLQ/retry paths
 * keep working; every other edge is one-way.
 */
export const ALLOWED_TRADE_TRANSITIONS: Record<TradeStatus, TradeStatus[]> = {
  [TradeStatus.PENDING]: [
    TradeStatus.EXECUTING,
    TradeStatus.CONFIRMED,
    TradeStatus.FAILED,
    TradeStatus.CANCELLED,
  ],
  [TradeStatus.EXECUTING]: [
    TradeStatus.CONFIRMED,
    TradeStatus.SETTLED,
    TradeStatus.COMPLETED,
    TradeStatus.FAILED,
    TradeStatus.CANCELLED,
  ],
  [TradeStatus.CONFIRMED]: [
    TradeStatus.SETTLED,
    TradeStatus.COMPLETED,
    TradeStatus.FAILED,
  ],
  [TradeStatus.FAILED]: [TradeStatus.PENDING, TradeStatus.EXECUTING],
  [TradeStatus.SETTLED]: [],
  [TradeStatus.COMPLETED]: [],
  [TradeStatus.CANCELLED]: [],
};

/** States from which no further transition is permitted. */
export const TERMINAL_TRADE_STATUSES: ReadonlySet<TradeStatus> = new Set([
  TradeStatus.SETTLED,
  TradeStatus.COMPLETED,
  TradeStatus.CANCELLED,
]);

export function isTerminalTradeStatus(status: TradeStatus): boolean {
  return TERMINAL_TRADE_STATUSES.has(status);
}

export function canTransitionTrade(from: TradeStatus, to: TradeStatus): boolean {
  return (ALLOWED_TRADE_TRANSITIONS[from] ?? []).includes(to);
}

/**
 * Throws a ConflictException when `to` is not a legal transition from `from`.
 * Callers must re-check under a row lock so concurrent writers cannot both
 * apply a transition (see PendingOrderReconciliationService).
 */
export function assertTradeTransitionAllowed(
  from: TradeStatus,
  to: TradeStatus,
): void {
  if (!canTransitionTrade(from, to)) {
    throw new ConflictException(
      `Cannot transition trade from ${from} to ${to}.`,
    );
  }
}

/**
 * Applies a validated transition to a trade-like object and records the
 * timestamp for the target state. Returns the previous status.
 */
export function applyTradeTransition<T extends { status: TradeStatus }>(
  trade: T,
  to: TradeStatus,
  now: Date = new Date(),
): TradeStatus {
  const from = trade.status;
  assertTradeTransitionAllowed(from, to);
  trade.status = to;

  const stamped = trade as T & {
    executedAt?: Date;
    closedAt?: Date;
    metadata?: Record<string, unknown>;
  };
  if (to === TradeStatus.CONFIRMED || to === TradeStatus.SETTLED || to === TradeStatus.COMPLETED) {
    stamped.executedAt = stamped.executedAt ?? now;
  }
  if (to === TradeStatus.SETTLED || to === TradeStatus.COMPLETED) {
    stamped.closedAt = stamped.closedAt ?? now;
  }
  stamped.metadata = {
    ...(stamped.metadata ?? {}),
    lastTransitionAt: now.toISOString(),
  };
  return from;
}

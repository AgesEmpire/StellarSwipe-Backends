import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import {
  TradeFailureCode,
  classifyTradeFailure,
  getTradeFailure,
} from '../errors/trade-failure-codes';

/** Circuit state for one follower/provider strategy pair. */
export enum FollowerCircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN',
}

export interface FollowerCircuitOptions {
  /** Consecutive transient failures before the strategy is paused. */
  failureThreshold: number;
  /** How long the strategy stays paused before a probe is allowed. */
  cooldownMs: number;
  /** Successful probes required to close the circuit again. */
  successThreshold: number;
}

export const DEFAULT_FOLLOWER_CIRCUIT_OPTIONS: Readonly<FollowerCircuitOptions> =
  Object.freeze({
    failureThreshold: 5,
    cooldownMs: 60_000,
    successThreshold: 1,
  });

/** Auditable state transition for a follower strategy circuit (#1526). */
export interface FollowerCircuitAuditEntry {
  strategyKey: string;
  followerId: string;
  providerId: string;
  from: FollowerCircuitState;
  to: FollowerCircuitState;
  reason: string;
  failureCode?: TradeFailureCode;
  at: Date;
}

export interface FollowerCircuitStatus {
  strategyKey: string;
  followerId: string;
  providerId: string;
  state: FollowerCircuitState;
  consecutiveFailures: number;
  lastFailureCode?: TradeFailureCode;
  lastFailureAt?: Date;
  openedAt?: Date;
  retryAfterMs: number;
}

interface StrategyCircuit {
  followerId: string;
  providerId: string;
  state: FollowerCircuitState;
  consecutiveFailures: number;
  probeSuccesses: number;
  lastFailureCode?: TradeFailureCode;
  lastFailureAt?: Date;
  openedAt?: Date;
}

/**
 * Raised when a follower strategy is paused by its circuit breaker.
 * Extends ServiceUnavailableException so existing callers keep working.
 */
export class FollowerCircuitOpenException extends ServiceUnavailableException {
  constructor(
    readonly strategyKey: string,
    readonly circuitState: FollowerCircuitState,
    readonly retryAfterMs: number,
  ) {
    super(
      `Follower strategy "${strategyKey}" is paused after repeated execution failures.`,
    );
    this.name = 'FollowerCircuitOpenException';
  }
}

/**
 * Circuit breaker for follower execution (#1526).
 *
 * Failure counting is scoped to a single (follower, provider) strategy pair,
 * so one strategy tripping never pauses another. Only transient failures
 * (per {@link TradeFailureCode} retryability) count toward the threshold;
 * permanent failures are surfaced to the caller without pausing the strategy.
 *
 * States:
 *  CLOSED    → normal; transient failures are counted consecutively
 *  OPEN      → strategy paused until the cooldown elapses
 *  HALF_OPEN → a probe is allowed; success closes, failure re-opens
 *
 * Every transition is recorded in an audit trail readable by authorized users.
 */
@Injectable()
export class FollowerExecutionCircuitBreakerService {
  private readonly logger = new Logger(
    FollowerExecutionCircuitBreakerService.name,
  );
  private readonly circuits = new Map<string, StrategyCircuit>();
  private readonly auditTrail: FollowerCircuitAuditEntry[] = [];

  constructor(
    private readonly options: FollowerCircuitOptions = DEFAULT_FOLLOWER_CIRCUIT_OPTIONS,
  ) {}

  /** Stable key scoping failure counting to one strategy. */
  strategyKey(followerId: string, providerId: string): string {
    return `${followerId}:${providerId}`;
  }

  /**
   * Runs `fn` under the strategy's circuit. Throws
   * {@link FollowerCircuitOpenException} while the strategy is paused.
   */
  async execute<T>(
    followerId: string,
    providerId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = this.strategyKey(followerId, providerId);
    const circuit = this.getOrCreate(key, followerId, providerId);

    if (circuit.state === FollowerCircuitState.OPEN) {
      if (!this.cooldownElapsed(circuit)) {
        throw new FollowerCircuitOpenException(
          key,
          FollowerCircuitState.OPEN,
          this.remainingCooldownMs(circuit),
        );
      }
      this.transition(key, circuit, FollowerCircuitState.HALF_OPEN, 'cooldown elapsed');
    }

    try {
      const result = await fn();
      this.onSuccess(key, circuit);
      return result;
    } catch (error) {
      this.onFailure(key, circuit, error);
      throw error;
    }
  }

  /** Whether the strategy is currently paused (OPEN and still cooling down). */
  isPaused(followerId: string, providerId: string): boolean {
    const circuit = this.circuits.get(this.strategyKey(followerId, providerId));
    if (!circuit || circuit.state !== FollowerCircuitState.OPEN) return false;
    return !this.cooldownElapsed(circuit);
  }

  /** Current state of a strategy circuit. */
  getState(followerId: string, providerId: string): FollowerCircuitState {
    return (
      this.circuits.get(this.strategyKey(followerId, providerId))?.state ??
      FollowerCircuitState.CLOSED
    );
  }

  /** Snapshot of a strategy circuit, or null when it has never failed. */
  getStatus(followerId: string, providerId: string): FollowerCircuitStatus | null {
    const key = this.strategyKey(followerId, providerId);
    const circuit = this.circuits.get(key);
    if (!circuit) return null;
    return {
      strategyKey: key,
      followerId: circuit.followerId,
      providerId: circuit.providerId,
      state: circuit.state,
      consecutiveFailures: circuit.consecutiveFailures,
      lastFailureCode: circuit.lastFailureCode,
      lastFailureAt: circuit.lastFailureAt,
      openedAt: circuit.openedAt,
      retryAfterMs:
        circuit.state === FollowerCircuitState.OPEN
          ? this.remainingCooldownMs(circuit)
          : 0,
    };
  }

  /** All strategy circuits, for authorized status views. */
  listStatuses(): FollowerCircuitStatus[] {
    return [...this.circuits.values()].map((circuit) => {
      const key = this.strategyKey(circuit.followerId, circuit.providerId);
      return {
        strategyKey: key,
        followerId: circuit.followerId,
        providerId: circuit.providerId,
        state: circuit.state,
        consecutiveFailures: circuit.consecutiveFailures,
        lastFailureCode: circuit.lastFailureCode,
        lastFailureAt: circuit.lastFailureAt,
        openedAt: circuit.openedAt,
        retryAfterMs:
          circuit.state === FollowerCircuitState.OPEN
            ? this.remainingCooldownMs(circuit)
            : 0,
      };
    });
  }

  /**
   * Audit trail of open/recovery transitions, most recent first. Pass a
   * follower/provider pair to scope the trail to one strategy.
   */
  getAuditLog(followerId?: string, providerId?: string): FollowerCircuitAuditEntry[] {
    const key =
      followerId && providerId ? this.strategyKey(followerId, providerId) : undefined;
    const entries = key
      ? this.auditTrail.filter((e) => e.strategyKey === key)
      : [...this.auditTrail];
    return entries.slice().reverse();
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private getOrCreate(
    key: string,
    followerId: string,
    providerId: string,
  ): StrategyCircuit {
    if (!this.circuits.has(key)) {
      this.circuits.set(key, {
        followerId,
        providerId,
        state: FollowerCircuitState.CLOSED,
        consecutiveFailures: 0,
        probeSuccesses: 0,
      });
    }
    return this.circuits.get(key)!;
  }

  private onSuccess(key: string, circuit: StrategyCircuit): void {
    circuit.consecutiveFailures = 0;
    if (circuit.state === FollowerCircuitState.HALF_OPEN) {
      circuit.probeSuccesses += 1;
      if (circuit.probeSuccesses >= this.options.successThreshold) {
        circuit.probeSuccesses = 0;
        this.transition(key, circuit, FollowerCircuitState.CLOSED, 'probe succeeded');
      }
    }
  }

  private onFailure(key: string, circuit: StrategyCircuit, error: unknown): void {
    const code = this.classify(error);
    if (!this.isTransient(code)) {
      // Permanent failures are the caller's problem, not the strategy's.
      return;
    }

    circuit.consecutiveFailures += 1;
    circuit.lastFailureCode = code;
    circuit.lastFailureAt = new Date();

    if (circuit.state === FollowerCircuitState.HALF_OPEN) {
      circuit.probeSuccesses = 0;
      circuit.openedAt = new Date();
      this.transition(key, circuit, FollowerCircuitState.OPEN, 'probe failed', code);
      return;
    }

    if (circuit.consecutiveFailures >= this.options.failureThreshold) {
      circuit.openedAt = new Date();
      this.transition(
        key,
        circuit,
        FollowerCircuitState.OPEN,
        `threshold reached (${circuit.consecutiveFailures} failures)`,
        code,
      );
    }
  }

  private transition(
    key: string,
    circuit: StrategyCircuit,
    to: FollowerCircuitState,
    reason: string,
    failureCode?: TradeFailureCode,
  ): void {
    const from = circuit.state;
    circuit.state = to;
    this.auditTrail.push({
      strategyKey: key,
      followerId: circuit.followerId,
      providerId: circuit.providerId,
      from,
      to,
      reason,
      failureCode,
      at: new Date(),
    });
    this.logger.warn(`[FollowerCircuit] "${key}" ${from} → ${to} (${reason})`);
  }

  private classify(error: unknown): TradeFailureCode {
    if (error instanceof FollowerCircuitOpenException) {
      return TradeFailureCode.PROVIDER_UNAVAILABLE;
    }
    const explicit = (error as { failureCode?: unknown })?.failureCode;
    if (typeof explicit === 'string') {
      return explicit as TradeFailureCode;
    }
    return classifyTradeFailure(error);
  }

  private isTransient(code: TradeFailureCode): boolean {
    return getTradeFailure(code).retryable;
  }

  private cooldownElapsed(circuit: StrategyCircuit): boolean {
    if (!circuit.openedAt) return true;
    return Date.now() - circuit.openedAt.getTime() >= this.options.cooldownMs;
  }

  private remainingCooldownMs(circuit: StrategyCircuit): number {
    if (!circuit.openedAt) return this.options.cooldownMs;
    return Math.max(
      0,
      this.options.cooldownMs - (Date.now() - circuit.openedAt.getTime()),
    );
  }
}

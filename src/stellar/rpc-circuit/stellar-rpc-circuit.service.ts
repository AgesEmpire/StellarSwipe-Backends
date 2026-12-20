import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Counter, Registry } from 'prom-client';
import {
  CircuitBreakerService,
  CircuitOpenException,
  CircuitState,
} from '../../http/circuit-breaker.service';
import { DependencyUnavailableException } from './dependency-unavailable.exception';
import {
  ConfigReader,
  STELLAR_RPC_CIRCUIT_NAMES,
  STELLAR_RPC_DEPENDENCIES,
  STELLAR_RPC_UPSTREAM,
  StellarRpcCircuitPolicy,
  StellarRpcDependency,
  isStellarRpcOutage,
  resolveStellarRpcCircuitPolicy,
} from './stellar-rpc-circuit.policy';

export interface StellarRpcCircuitExecuteOptions {
  /** Overrides the default outage classifier (isStellarRpcOutage). */
  isFailure?: (error: unknown) => boolean;
}

export interface StellarRpcCircuitTransition {
  from: CircuitState;
  to: CircuitState;
  at: string;
}

export interface StellarRpcCircuitSnapshot {
  dependency: StellarRpcDependency;
  upstream: string;
  circuit: string;
  state: CircuitState;
  consecutiveFailures: number;
  openedAt: string | null;
  lastFailureAt: string | null;
  retryAfterSeconds: number | null;
  policy: StellarRpcCircuitPolicy;
  counters: {
    rejected: number;
    opened: number;
    recovered: number;
  };
  lastTransition: StellarRpcCircuitTransition | null;
}

const REJECTIONS_METRIC = 'stellar_rpc_circuit_rejections_total';
const TRANSITIONS_METRIC = 'stellar_rpc_circuit_transitions_total';

interface DependencyCounters {
  rejected: number;
  opened: number;
  recovered: number;
  lastTransition: StellarRpcCircuitTransition | null;
  /** Last state this service saw; transitions are counted against it, once. */
  lastObservedState: CircuitState;
}

/**
 * Counters live with the CircuitBreakerService that owns the circuit state, so
 * every StellarRpcCircuitService built on the same breaker (Stellar and
 * Soroban modules) reports the same numbers.
 */
const SHARED_COUNTERS = new WeakMap<CircuitBreakerService, Map<StellarRpcDependency, DependencyCounters>>();

/**
 * #1606 — Circuit breaking for Stellar RPC dependencies.
 *
 * Routes Horizon / Soroban calls through CircuitBreakerService with
 * per-dependency, config-driven thresholds (see stellar-rpc-circuit.policy).
 * While a circuit is open the call is not attempted and a
 * DependencyUnavailableException (HTTP 503, code DEPENDENCY_UNAVAILABLE) is
 * thrown instead, so API handlers and workers see one stable error.
 *
 * Only outage-class errors count against the circuit; a 4xx answer means the
 * dependency is up and never opens it.
 *
 * Metrics: CircuitBreakerService already exports circuit_breaker_state /
 * _transitions_total / _calls_total by circuit name. This adds
 * stellar_rpc_circuit_rejections_total{dependency,circuit} and
 * stellar_rpc_circuit_transitions_total{dependency,from,to}, and an
 * in-process snapshot (getSnapshot) for status endpoints.
 */
@Injectable()
export class StellarRpcCircuitService {
  private readonly logger = new Logger(StellarRpcCircuitService.name);
  private readonly policies: Record<StellarRpcDependency, StellarRpcCircuitPolicy>;
  private readonly counters: Map<StellarRpcDependency, DependencyCounters>;
  private readonly rejectionsCounter?: Counter;
  private readonly transitionsCounter?: Counter;

  constructor(
    private readonly circuitBreaker: CircuitBreakerService,
    @Optional() config?: ConfigService,
  ) {
    let shared = SHARED_COUNTERS.get(circuitBreaker);
    if (!shared) {
      shared = new Map();
      SHARED_COUNTERS.set(circuitBreaker, shared);
    }
    this.counters = shared;

    // ConfigService reads process.env too; fall back to it when constructed
    // outside DI so every instance resolves the same policy.
    const read: ConfigReader = (key) => (config ? config.get(key) : process.env[key]);
    this.policies = {} as Record<StellarRpcDependency, StellarRpcCircuitPolicy>;
    for (const dependency of STELLAR_RPC_DEPENDENCIES) {
      const { policy, invalidKeys } = resolveStellarRpcCircuitPolicy(dependency, read);
      this.policies[dependency] = policy;
      if (invalidKeys.length) {
        this.logger.warn(
          `Ignoring invalid circuit settings for ${dependency}: ${invalidKeys.join(', ')} (using defaults)`,
        );
      }
    }

    const registry = circuitBreaker.metricsRegistry;
    if (registry) {
      this.rejectionsCounter = this.counter(registry, REJECTIONS_METRIC,
        'Stellar RPC calls rejected because the dependency circuit was open',
        ['dependency', 'circuit']);
      this.transitionsCounter = this.counter(registry, TRANSITIONS_METRIC,
        'Stellar RPC circuit state transitions by dependency',
        ['dependency', 'from', 'to']);
    }
  }

  policyFor(dependency: StellarRpcDependency): StellarRpcCircuitPolicy {
    return { ...this.policies[dependency] };
  }

  getState(dependency: StellarRpcDependency): CircuitState {
    return this.circuitBreaker.getState(STELLAR_RPC_CIRCUIT_NAMES[dependency]);
  }

  /**
   * Runs `fn` through the dependency's circuit. Throws
   * DependencyUnavailableException without calling `fn` while the circuit is
   * open; otherwise returns or rethrows whatever `fn` does.
   */
  async execute<T>(
    dependency: StellarRpcDependency,
    fn: () => Promise<T>,
    options: StellarRpcCircuitExecuteOptions = {},
  ): Promise<T> {
    const circuit = STELLAR_RPC_CIRCUIT_NAMES[dependency];
    const policy = this.policies[dependency];

    try {
      return await this.circuitBreaker.execute(circuit, fn, {
        ...policy,
        isFailure: options.isFailure ?? isStellarRpcOutage,
      });
    } catch (error) {
      if (error instanceof CircuitOpenException && error.circuit === circuit) {
        this.recordRejection(dependency, circuit);
        throw new DependencyUnavailableException(
          STELLAR_RPC_UPSTREAM[dependency],
          circuit,
          DependencyUnavailableException.retryAfterSecondsFromMs(error.retryAfterMs),
        );
      }
      throw error;
    } finally {
      this.observeState(dependency, this.circuitBreaker.getState(circuit));
    }
  }

  getSnapshot(): StellarRpcCircuitSnapshot[] {
    const stats = this.circuitBreaker.getAllStats();
    return STELLAR_RPC_DEPENDENCIES.map((dependency) => {
      const circuit = STELLAR_RPC_CIRCUIT_NAMES[dependency];
      const policy = this.policies[dependency];
      const s = stats[circuit];
      const state = s?.state ?? CircuitState.CLOSED;
      const counters = this.countersFor(dependency);
      return {
        dependency,
        upstream: STELLAR_RPC_UPSTREAM[dependency],
        circuit,
        state,
        consecutiveFailures: s?.failures ?? 0,
        openedAt: state === CircuitState.CLOSED ? null : s?.openedAt?.toISOString() ?? null,
        lastFailureAt: s?.lastFailureAt?.toISOString() ?? null,
        retryAfterSeconds:
          state === CircuitState.OPEN
            ? DependencyUnavailableException.retryAfterSecondsFromMs(
                this.circuitBreaker.getRetryAfterMs(circuit, policy),
              )
            : null,
        policy: { ...policy },
        counters: {
          rejected: counters.rejected,
          opened: counters.opened,
          recovered: counters.recovered,
        },
        lastTransition: counters.lastTransition,
      };
    });
  }

  private recordRejection(dependency: StellarRpcDependency, circuit: string): void {
    this.countersFor(dependency).rejected += 1;
    this.rejectionsCounter?.inc({ dependency, circuit });
  }

  private observeState(dependency: StellarRpcDependency, to: CircuitState): void {
    const counters = this.countersFor(dependency);
    const from = counters.lastObservedState;
    if (from === to) return;
    counters.lastObservedState = to;
    if (to === CircuitState.OPEN) counters.opened += 1;
    if (to === CircuitState.CLOSED) counters.recovered += 1;
    counters.lastTransition = { from, to, at: new Date().toISOString() };
    this.transitionsCounter?.inc({ dependency, from, to });

    const message = `Stellar RPC circuit ${dependency}: ${from} -> ${to}`;
    if (to === CircuitState.OPEN) this.logger.warn(message);
    else this.logger.log(message);
  }

  private countersFor(dependency: StellarRpcDependency): DependencyCounters {
    let counters = this.counters.get(dependency);
    if (!counters) {
      counters = {
        rejected: 0,
        opened: 0,
        recovered: 0,
        lastTransition: null,
        lastObservedState: CircuitState.CLOSED,
      };
      this.counters.set(dependency, counters);
    }
    return counters;
  }

  /** Reuses an already-registered metric so a second instance cannot crash on duplicate registration. */
  private counter(registry: Registry, name: string, help: string, labelNames: string[]): Counter {
    const existing = registry.getSingleMetric(name);
    if (existing) return existing as Counter;
    return new Counter({ name, help, labelNames, registers: [registry] });
  }
}

import { Injectable, Logger, Optional } from '@nestjs/common';
import * as StellarSdk from '@stellar/stellar-sdk';
import { StellarConfigService } from '../../config/stellar.service';
import { CircuitBreakerService } from '../../http/circuit-breaker.service';
import {
  HorizonEndpointHealth,
  HorizonEndpointSelectorService,
} from './horizon-endpoint-selector.service';
import { StellarRpcCircuitService } from '../rpc-circuit/stellar-rpc-circuit.service';
import { StellarRpcDependency } from '../rpc-circuit/stellar-rpc-circuit.policy';

/**
 * StellarProviderService
 *
 * Wraps raw Horizon SDK calls with the existing CircuitBreakerService so that:
 * - Read operations (account, transactions, offers) fail-fast when Horizon
 *   is unavailable, returning a ServiceUnavailableException immediately.
 * - Write operations (transaction submission) also protect workers but do
 *   NOT silently swallow errors — callers receive the exception and can
 *   persist the hash for later reconciliation.
 *
 * #1606 — Circuits are driven by StellarRpcCircuitService: thresholds come
 * from STELLAR_RPC_CIRCUIT_* config (defaults: reads open after 5
 * consecutive outage failures and probe after 30 s; writes after 8 and
 * 60 s), only outage-class errors (network, timeout, 5xx, 429) count, and
 * an open circuit fails fast with DependencyUnavailableException
 * (503, code DEPENDENCY_UNAVAILABLE).
 *
 * #1373 — Each call additionally goes through HorizonEndpointSelectorService
 * to pick among the configured Horizon endpoints (`STELLAR_HORIZON_URLS`),
 * avoiding ones currently reported unhealthy and letting recovered ones
 * rejoin. This only ever changes which Horizon URL is hit for the request;
 * `network` / `networkPassphrase` always come from `StellarConfigService`
 * and are never affected by endpoint selection, so failover can't silently
 * move a caller onto a different Stellar network.
 */
@Injectable()
export class StellarProviderService {
  private readonly logger = new Logger(StellarProviderService.name);
  private readonly servers = new Map<string, StellarSdk.Horizon.Server>();
  private readonly rpcCircuit: StellarRpcCircuitService;

  constructor(
    private readonly stellarConfig: StellarConfigService,
    private readonly circuitBreaker: CircuitBreakerService,
    private readonly endpointSelector: HorizonEndpointSelectorService,
    @Optional() rpcCircuit?: StellarRpcCircuitService,
  ) {
    this.rpcCircuit = rpcCircuit ?? new StellarRpcCircuitService(circuitBreaker);
  }

  /** Load account data — uses the read circuit. */
  async loadAccount(publicKey: string): Promise<StellarSdk.AccountResponse> {
    return this.executeWithFailover('horizon-read', (server) =>
      server.loadAccount(publicKey),
    );
  }

  /** Fetch the latest ledger sequence — uses the read circuit. */
  async fetchLatestLedger(): Promise<number> {
    return this.executeWithFailover('horizon-read', async (server) => {
      const ledgers = await server.ledgers().order('desc').limit(1).call();
      return ledgers.records[0].sequence;
    });
  }

  /**
   * #1611 — Fetch Horizon fee stats together with the close time of the
   * ledger they describe, so callers can tell how fresh the data is.
   * Uses the read circuit.
   */
  async fetchFeeStats(): Promise<{
    feeStats: StellarSdk.Horizon.HorizonApi.FeeStatsResponse;
    ledgerClosedAt: string | null;
  }> {
    return this.executeWithFailover('horizon-read', async (server) => {
      const feeStats = await server.feeStats();
      const sequence = Number(feeStats.last_ledger);
      let ledgerClosedAt: string | null = null;
      if (Number.isInteger(sequence) && sequence > 0) {
        const ledger = (await server.ledgers().ledger(sequence).call()) as unknown as {
          closed_at?: string;
        };
        ledgerClosedAt = ledger?.closed_at ?? null;
      }
      return { feeStats, ledgerClosedAt };
    });
  }

  /** Submit a signed transaction envelope — uses the write circuit. */
  async submitTransaction(
    transaction: StellarSdk.Transaction | StellarSdk.FeeBumpTransaction,
  ): Promise<StellarSdk.Horizon.HorizonApi.SubmitTransactionResponse> {
    // Write operations use a higher default failure threshold (see
    // DEFAULT_STELLAR_RPC_CIRCUIT_POLICIES) so transient blips don't block submissions.
    return this.executeWithFailover('horizon-write', (server) =>
      server.submitTransaction(transaction),
    );
  }

  /** Expose current circuit states for health checks / metrics endpoints. */
  getCircuitStates(): { read: string; write: string } {
    return {
      read: this.rpcCircuit.getState('horizon-read'),
      write: this.rpcCircuit.getState('horizon-write'),
    };
  }

  /** Expose current Horizon endpoint health for health checks / metrics endpoints. */
  getEndpointHealth(): HorizonEndpointHealth[] {
    return this.endpointSelector.getStatus();
  }

  /**
   * Selects a Horizon endpoint, runs `fn` against it through the named
   * circuit breaker, and reports the outcome back to the endpoint selector
   * so unhealthy endpoints are avoided on subsequent calls and recovered
   * ones rejoin the rotation.
   */
  private async executeWithFailover<T>(
    dependency: StellarRpcDependency,
    fn: (server: StellarSdk.Horizon.Server) => Promise<T>,
  ): Promise<T> {
    const url = this.endpointSelector.selectEndpoint();
    const server = this.serverFor(url);

    return this.rpcCircuit.execute(dependency, async () => {
      try {
        const result = await fn(server);
        this.endpointSelector.reportSuccess(url);
        return result;
      } catch (error) {
        this.endpointSelector.reportFailure(url);
        throw error;
      }
    });
  }

  private serverFor(url: string): StellarSdk.Horizon.Server {
    let server = this.servers.get(url);
    if (!server) {
      server = new StellarSdk.Horizon.Server(url);
      this.servers.set(url, server);
    }
    return server;
  }
}

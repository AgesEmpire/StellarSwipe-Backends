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
/**
 * #1593 — Lifecycle state of a submitted Stellar transaction, tracked
 * independently of the RPC response.
 */
export type TrackedSubmissionStatus =
  | 'pending'
  | 'confirmed'
  | 'failed'
  | 'unresolved';

export interface TrackedSubmissionResult {
  /** Transaction hash, known before submission and independent of the RPC outcome. */
  hash: string;
  status: TrackedSubmissionStatus;
  errorDetail?: string;
}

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

  /**
   * #1593 — Submit a signed transaction while tracking its hash and status
   * independently of the RPC response.
   *
   * A timeout or dropped connection does not tell us whether the network
   * accepted the envelope, so the outcome is classified as:
   *  - `confirmed`  — Horizon returned a successful submission.
   *  - `failed`     — Horizon returned a definitive rejection (result codes).
   *  - `pending`    — the submission was ambiguous (timeout / network error)
   *                   and the hash is not yet visible on the network.
   *  - `unresolved` — the submission was ambiguous and the network state could
   *                   not be determined (Horizon lookup also failed).
   *
   * Before any retry that could duplicate the submission, the network state is
   * queried by hash so an already-accepted transaction is never resubmitted.
   */
  async submitTransactionTracked(
    transaction: StellarSdk.Transaction | StellarSdk.FeeBumpTransaction,
  ): Promise<TrackedSubmissionResult> {
    const hash = transaction.hash().toString('hex');

    try {
      const response = await this.submitTransaction(transaction);
      if (response.successful === false) {
        return {
          hash,
          status: 'failed',
          errorDetail: JSON.stringify((response as any).extras?.result_codes),
        };
      }
      return { hash, status: 'confirmed' };
    } catch (error) {
      const resultCodes = (error as any)?.response?.data?.extras?.result_codes;
      if (resultCodes) {
        // Definitive rejection — the network did not accept the transaction.
        return {
          hash,
          status: 'failed',
          errorDetail: JSON.stringify(resultCodes),
        };
      }

      // Ambiguous outcome (timeout, connection reset, 5xx). Query the network
      // before reporting anything so a retry cannot duplicate the submission.
      const networkState = await this.queryTransactionState(hash);
      if (networkState === 'confirmed' || networkState === 'failed') {
        return { hash, status: networkState };
      }
      if (networkState === 'not_found') {
        return {
          hash,
          status: 'pending',
          errorDetail: (error as Error).message,
        };
      }
      return {
        hash,
        status: 'unresolved',
        errorDetail: (error as Error).message,
      };
    }
  }

  /**
   * Query Horizon for the state of a transaction by hash.
   * Returns `not_found` when Horizon has no record of it, and `unresolved`
   * when the lookup itself failed (network error / 5xx).
   */
  async queryTransactionState(
    hash: string,
  ): Promise<'confirmed' | 'failed' | 'not_found' | 'unresolved'> {
    try {
      const tx = await this.executeWithFailover('horizon-read', (server) =>
        server.transactions().transaction(hash).call(),
      );
      return (tx as any).successful === false ? 'failed' : 'confirmed';
    } catch (error) {
      const status = (error as any)?.response?.status as number | undefined;
      if (status === 404) return 'not_found';
      this.logger.warn(
        `Horizon lookup for tx ${hash} failed (status=${status ?? 'unknown'}): ${(error as Error).message}`,
      );
      return 'unresolved';
    }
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
    // #1605 — key the client pool by network scope as well as URL so a
    // Horizon client can never be reused across testnet and mainnet.
    const scope =
      this.stellarConfig.networkScope ??
      (this.stellarConfig.network === 'public' ? 'public' : 'testnet');
    const key = `${scope}:${url}`;
    let server = this.servers.get(key);
    if (!server) {
      server = new StellarSdk.Horizon.Server(url);
      this.servers.set(key, server);
    }
    return server;
  }
}

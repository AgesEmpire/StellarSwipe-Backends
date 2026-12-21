import { Injectable } from '@nestjs/common';
import * as StellarSdk from '@stellar/stellar-sdk';
import { StellarConfigService } from '../../config/stellar.service';
import { LedgerObservation } from './settlement-finality';

export const SETTLEMENT_LEDGER_READER = Symbol('SETTLEMENT_LEDGER_READER');

/** Read-only network view used to observe settlement progress. */
export interface SettlementLedgerReader {
  observe(transactionHash: string): Promise<LedgerObservation>;
}

/** Maps a lookup error to a stable code; raw messages may carry URLs. */
export function classifyLookupError(error: unknown): string {
  const status = (error as any)?.response?.status;
  if (typeof status === 'number') {
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'UPSTREAM_UNAVAILABLE';
    return 'UPSTREAM_REJECTED';
  }
  const code = String((error as any)?.code ?? '');
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return 'TIMEOUT';
  if (code) return 'NETWORK_ERROR';
  return 'LOOKUP_ERROR';
}

@Injectable()
export class HorizonSettlementLedgerReader implements SettlementLedgerReader {
  private server?: StellarSdk.Horizon.Server;

  constructor(private readonly stellarConfig: StellarConfigService) {}

  async observe(transactionHash: string): Promise<LedgerObservation> {
    this.server ??= new StellarSdk.Horizon.Server(this.stellarConfig.horizonUrl);
    try {
      const tx: any = await this.server.transactions().transaction(transactionHash).call();
      const latest: any = await this.server.ledgers().order('desc').limit(1).call();
      const latestLedger = Number(latest?.records?.[0]?.sequence ?? tx.ledger_attr ?? tx.ledger);
      return {
        kind: 'found',
        successful: tx.successful === true,
        ledger: Number(tx.ledger_attr ?? tx.ledger),
        latestLedger,
        closedAt: tx.created_at ? new Date(tx.created_at) : undefined,
      };
    } catch (error) {
      if ((error as any)?.response?.status === 404) return { kind: 'not_found' };
      return { kind: 'lookup_failed', errorCode: classifyLookupError(error) };
    }
  }
}

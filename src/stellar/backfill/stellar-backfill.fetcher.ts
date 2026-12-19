import { Injectable } from '@nestjs/common';
import { Horizon, SorobanRpc } from '@stellar/stellar-sdk';
import { StellarConfigService } from '../../config/stellar.service';
import {
  BackfillFetcher,
  BackfillPage,
  BackfillPageRequest,
  BackfillRecord,
} from './backfill.types';

/**
 * Reads historical Stellar records from Horizon (account transactions and
 * effects) and Soroban RPC (contract events). Page boundaries are always
 * expressed with the upstream paging token so the worker can checkpoint
 * after every page and resume without gaps.
 */
@Injectable()
export class StellarBackfillFetcher implements BackfillFetcher {
  private readonly horizon: Horizon.Server;
  private readonly soroban: SorobanRpc.Server;

  constructor(stellarConfig: StellarConfigService) {
    this.horizon = new Horizon.Server(stellarConfig.horizonUrl);
    this.soroban = new SorobanRpc.Server(stellarConfig.sorobanRpcUrl);
  }

  async fetchPage(request: BackfillPageRequest): Promise<BackfillPage> {
    const { range, cursor, pageSize } = request;

    switch (range.source) {
      case 'account_transactions':
        return this.fetchHorizonAccountPage('transactions', range.target, cursor, pageSize);
      case 'account_effects':
        return this.fetchHorizonAccountPage('effects', range.target, cursor, pageSize);
      case 'contract_events':
        return this.fetchContractEventsPage(range.target, range.fromLedger, cursor, pageSize);
      default:
        throw new Error(`Unsupported backfill source: ${(range as any).source}`);
    }
  }

  private async fetchHorizonAccountPage(
    stream: 'transactions' | 'effects',
    accountId: string,
    cursor: string | undefined,
    pageSize: number,
  ): Promise<BackfillPage> {
    const builder =
      stream === 'transactions'
        ? this.horizon.transactions().forAccount(accountId)
        : this.horizon.effects().forAccount(accountId);

    if (cursor) {
      builder.cursor(cursor);
    }

    const page: any = await builder.order('asc').limit(pageSize).call();
    return {
      records: this.toRecords(
        page?.records ?? [],
        `horizon ${stream} for ${accountId}`,
        ['paging_token'],
      ),
    };
  }

  private async fetchContractEventsPage(
    contractId: string,
    fromLedger: number | undefined,
    cursor: string | undefined,
    pageSize: number,
  ): Promise<BackfillPage> {
    const request: Record<string, any> = {
      filters: [{ type: 'contract', contractIds: [contractId] }],
      limit: pageSize,
    };

    if (cursor) {
      request.cursor = cursor;
    } else {
      if (fromLedger === undefined || fromLedger === null) {
        throw new Error(
          'contract_events range requires fromCursor, a stored checkpoint, or fromLedger',
        );
      }
      request.startLedger = fromLedger;
    }

    const response: any = await (this.soroban as any).getEvents(request);
    return {
      records: this.toRecords(
        response?.events ?? [],
        `soroban contract events for ${contractId}`,
        ['pagingToken', 'paging_token', 'cursor'],
      ),
    };
  }

  private toRecords(
    rawRecords: any[],
    label: string,
    tokenFields: string[],
  ): BackfillRecord[] {
    return rawRecords.map((payload) => {
      let token: any;
      for (const field of tokenFields) {
        if (payload?.[field] !== undefined && payload?.[field] !== null && payload[field] !== '') {
          token = payload[field];
          break;
        }
      }
      if (token === undefined) {
        throw new Error(`${label} record is missing a paging token`);
      }
      return {
        pagingToken: String(token),
        payload,
      };
    });
  }
}

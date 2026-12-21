import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Between, In, Repository } from 'typeorm';
import { Trade } from '../../trades/entities/trade.entity';
import { Position } from '../../portfolio/entities/position.entity';
import { OnChainEvent, OnChainEventType } from '../entities/on-chain-event.entity';
import {
  LedgerTradeMismatchType,
  LedgerTradeReconciliationMismatch,
} from './ledger-trade-reconciliation.entity';

/** A ledger-confirmed operation, keyed by stable transaction + operation ids. */
export interface LedgerOperationFact {
  txHash: string;
  operationId: string;
  ledger?: number;
  amount?: string;
  baseAsset?: string;
  counterAsset?: string;
  side?: string;
}

export interface LedgerTradeReconciliationItem {
  txHash: string;
  operationId: string;
  tradeId?: string;
  mismatchType: LedgerTradeMismatchType;
  detail?: string;
}

export interface LedgerTradeReconciliationReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  ledgerOperations: number;
  tradesExamined: number;
  matched: number;
  mismatches: number;
  recorded: number;
  alreadyRecorded: number;
  items: LedgerTradeReconciliationItem[];
}

/** Stable key for matching a ledger operation to a recorded trade. */
export function ledgerOperationKey(txHash: string, operationId: string): string {
  return `${txHash}:${operationId}`;
}

/**
 * Reconciles ledger-confirmed Stellar operations against recorded trade and
 * position state (#1594).
 *
 * Guarantees:
 * - Matching is on stable transaction hash + operation id, never on amounts or
 *   timestamps.
 * - Ledger facts are read-only: mismatches are appended to
 *   `ledger_trade_reconciliation_mismatches` and never rewrite the ledger
 *   snapshot or the trade/position rows.
 * - Idempotent: the mismatch table is unique on
 *   (tx_hash, operation_id, mismatch_type), so re-running a period records
 *   nothing new and reports the same mismatches.
 */
@Injectable()
export class LedgerTradeReconciliationService {
  private readonly logger = new Logger(LedgerTradeReconciliationService.name);

  constructor(
    @InjectRepository(OnChainEvent)
    private readonly onChainEventRepo: Repository<OnChainEvent>,
    @InjectRepository(Trade)
    private readonly tradeRepo: Repository<Trade>,
    @InjectRepository(Position)
    private readonly positionRepo: Repository<Position>,
    @InjectRepository(LedgerTradeReconciliationMismatch)
    private readonly mismatchRepo: Repository<LedgerTradeReconciliationMismatch>,
  ) {}

  /**
   * Reconciles every ledger-confirmed trade operation in [periodStart, periodEnd]
   * against the trades recorded for the same period.
   */
  async reconcile(
    periodStart: Date,
    periodEnd: Date,
  ): Promise<LedgerTradeReconciliationReport> {
    const runId = randomUUID();
    const startedAt = new Date().toISOString();

    const events = await this.onChainEventRepo.find({
      where: {
        eventType: OnChainEventType.TRADE_EXECUTED,
        ledgerCloseTime: Between(periodStart, periodEnd),
      },
      order: { ledger: 'ASC', eventIndex: 'ASC' },
    });

    const ledgerOps = events.map((event) => this.toLedgerFact(event));

    const trades = await this.tradeRepo.find({
      where: { createdAt: Between(periodStart, periodEnd) },
    });

    const tradesByKey = new Map<string, Trade>();
    for (const trade of trades) {
      if (!trade.transactionHash) continue;
      const operationId = this.operationIdOf(trade);
      tradesByKey.set(ledgerOperationKey(trade.transactionHash, operationId), trade);
    }

    const items: LedgerTradeReconciliationItem[] = [];
    const matchedKeys = new Set<string>();

    for (const op of ledgerOps) {
      const key = ledgerOperationKey(op.txHash, op.operationId);
      const trade = tradesByKey.get(key);
      if (!trade) {
        items.push({
          txHash: op.txHash,
          operationId: op.operationId,
          mismatchType: LedgerTradeMismatchType.MISSING_TRADE,
          detail: 'Ledger operation has no matching recorded trade',
        });
        continue;
      }
      matchedKeys.add(key);
      items.push(...(await this.compare(op, trade)));
    }

    for (const [key, trade] of tradesByKey) {
      if (matchedKeys.has(key)) continue;
      const operationId = this.operationIdOf(trade);
      items.push({
        txHash: trade.transactionHash as string,
        operationId,
        tradeId: trade.id,
        mismatchType: LedgerTradeMismatchType.MISSING_LEDGER_OPERATION,
        detail: 'Recorded trade has no matching ledger operation',
      });
    }

    const { recorded, alreadyRecorded } = await this.recordMismatches(runId, items);

    const report: LedgerTradeReconciliationReport = {
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      ledgerOperations: ledgerOps.length,
      tradesExamined: trades.length,
      matched: matchedKeys.size,
      mismatches: items.length,
      recorded,
      alreadyRecorded,
      items,
    };

    this.logger.log(
      `Ledger trade reconciliation ${runId}: ops=${report.ledgerOperations} trades=${report.tradesExamined} matched=${report.matched} mismatches=${report.mismatches} recorded=${recorded}`,
    );
    return report;
  }

  /** Builds the ledger fact from a persisted on-chain event payload. */
  private toLedgerFact(event: OnChainEvent): LedgerOperationFact {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const operationId =
      (payload.id as string | undefined) ??
      (payload.paging_token as string | undefined) ??
      `${event.txHash}:${event.eventIndex}`;
    return {
      txHash: event.txHash,
      operationId: String(operationId),
      ledger: event.ledger,
      amount: payload.amount !== undefined ? String(payload.amount) : undefined,
      baseAsset: this.assetOf(payload, 'base_asset', 'selling_asset_code'),
      counterAsset: this.assetOf(payload, 'counter_asset', 'buying_asset_code'),
      side: (payload.side as string | undefined) ?? undefined,
    };
  }

  private assetOf(
    payload: Record<string, unknown>,
    primary: string,
    fallback: string,
  ): string | undefined {
    const value = payload[primary] ?? payload[fallback];
    return value === undefined || value === null ? undefined : String(value);
  }

  /** Operation id recorded on the trade, falling back to the tx-level id. */
  private operationIdOf(trade: Trade): string {
    const anyTrade = trade as unknown as Record<string, unknown>;
    const explicit = anyTrade.operationId ?? anyTrade.operation_id;
    return explicit ? String(explicit) : '0';
  }

  /** Compares a matched ledger operation against its recorded trade. */
  private async compare(
    op: LedgerOperationFact,
    trade: Trade,
  ): Promise<LedgerTradeReconciliationItem[]> {
    const items: LedgerTradeReconciliationItem[] = [];
    const base = { txHash: op.txHash, operationId: op.operationId, tradeId: trade.id };

    if (op.amount !== undefined && String(trade.amount) !== op.amount) {
      items.push({
        ...base,
        mismatchType: LedgerTradeMismatchType.AMOUNT_MISMATCH,
        detail: `ledger=${op.amount} internal=${trade.amount}`,
      });
    }

    if (op.baseAsset !== undefined && trade.baseAsset !== op.baseAsset) {
      items.push({
        ...base,
        mismatchType: LedgerTradeMismatchType.ASSET_MISMATCH,
        detail: `ledger=${op.baseAsset} internal=${trade.baseAsset}`,
      });
    }

    if (op.side !== undefined && String(trade.side) !== op.side) {
      items.push({
        ...base,
        mismatchType: LedgerTradeMismatchType.SIDE_MISMATCH,
        detail: `ledger=${op.side} internal=${trade.side}`,
      });
    }

    if (op.ledger !== undefined && trade.ledger !== undefined && trade.ledger !== op.ledger) {
      items.push({
        ...base,
        mismatchType: LedgerTradeMismatchType.LEDGER_MISMATCH,
        detail: `ledger=${op.ledger} internal=${trade.ledger}`,
      });
    }

    return items;
  }

  /**
   * Appends mismatches idempotently. Existing rows are left untouched so the
   * ledger snapshot recorded on first observation is never rewritten.
   */
  private async recordMismatches(
    runId: string,
    items: LedgerTradeReconciliationItem[],
  ): Promise<{ recorded: number; alreadyRecorded: number }> {
    if (items.length === 0) return { recorded: 0, alreadyRecorded: 0 };

    const existing = await this.mismatchRepo.find({
      where: {
        txHash: In([...new Set(items.map((i) => i.txHash))]),
      },
    });
    const existingKeys = new Set(
      existing.map((row) =>
        `${row.txHash}:${row.operationId}:${row.mismatchType}`,
      ),
    );

    let recorded = 0;
    let alreadyRecorded = 0;

    for (const item of items) {
      const key = `${item.txHash}:${item.operationId}:${item.mismatchType}`;
      if (existingKeys.has(key)) {
        alreadyRecorded += 1;
        continue;
      }
      existingKeys.add(key);

      const position = item.tradeId
        ? await this.positionRepo.findOne({ where: { tradeId: item.tradeId } })
        : null;

      await this.mismatchRepo
        .createQueryBuilder()
        .insert()
        .into(LedgerTradeReconciliationMismatch)
        .values({
          runId,
          txHash: item.txHash,
          operationId: item.operationId,
          tradeId: item.tradeId ?? null,
          positionId: position?.id ?? null,
          mismatchType: item.mismatchType,
          ledgerSnapshot: { txHash: item.txHash, operationId: item.operationId },
          internalSnapshot: item.tradeId ? { tradeId: item.tradeId } : null,
          detail: item.detail ?? null,
        })
        .orIgnore()
        .execute();
      recorded += 1;
    }

    return { recorded, alreadyRecorded };
  }
}

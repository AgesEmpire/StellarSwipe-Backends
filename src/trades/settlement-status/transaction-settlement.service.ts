import { Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Trade } from '../entities/trade.entity';
import {
  FinalityPolicy,
  SettlementSnapshot,
  SettlementState,
  applyObservation,
  isTerminalSettlementState,
  ledgerConfirmations,
  resolveFinalityPolicy,
} from './settlement-finality';
import { SETTLEMENT_LEDGER_READER, SettlementLedgerReader } from './settlement-ledger.reader';
import { TransactionSettlementStatus } from './transaction-settlement-status.entity';

/** A non-final status is re-checked on read at most this often. */
export const SETTLEMENT_REFRESH_MIN_INTERVAL_MS = 5_000;
const MAX_WRITE_ATTEMPTS = 3;

export interface SettlementStatusView {
  tradeId: string | null;
  transactionHash: string;
  state: SettlementState;
  isFinal: boolean;
  ledger: number | null;
  confirmations: number;
  requiredConfirmations: number;
  submittedAt: string;
  includedAt: string | null;
  finalizedAt: string | null;
  failedAt: string | null;
  lastCheckedAt: string | null;
  lastCheckOutcome: string | null;
  lastCheckErrorCode: string | null;
}

const iso = (d?: Date | null): string | null => (d ? new Date(d).toISOString() : null);

@Injectable()
export class TransactionSettlementService {
  private readonly logger = new Logger(TransactionSettlementService.name);
  private readonly policy: FinalityPolicy;

  constructor(
    @InjectRepository(TransactionSettlementStatus)
    private readonly statusRepo: Repository<TransactionSettlementStatus>,
    @InjectRepository(Trade)
    private readonly tradeRepo: Repository<Trade>,
    @Inject(SETTLEMENT_LEDGER_READER)
    private readonly reader: SettlementLedgerReader,
    @Optional() config?: ConfigService,
  ) {
    this.policy = resolveFinalityPolicy(
      config?.get('SETTLEMENT_FINALITY_LEDGER_CONFIRMATIONS'),
    );
  }

  /** Idempotently records that a transaction hash was submitted. */
  async recordSubmission(
    transactionHash: string,
    tradeId?: string | null,
    submittedAt: Date = new Date(),
  ): Promise<TransactionSettlementStatus> {
    const existing = await this.statusRepo.findOne({ where: { transactionHash } });
    if (existing) return existing;

    await this.statusRepo
      .createQueryBuilder()
      .insert()
      .into(TransactionSettlementStatus)
      .values({
        transactionHash,
        tradeId: tradeId ?? null,
        state: SettlementState.SUBMITTED,
        requiredConfirmations: this.policy.requiredLedgerConfirmations,
        submittedAt,
      })
      .orIgnore()
      .execute();

    return this.statusRepo.findOneOrFail({ where: { transactionHash } });
  }

  /**
   * Looks the transaction up and advances its state. Lookup failures are
   * recorded (last checked time + error code) but never lower the state.
   */
  async refresh(transactionHash: string): Promise<TransactionSettlementStatus> {
    let status = await this.statusRepo.findOne({ where: { transactionHash } });
    if (!status) throw new NotFoundException(`No settlement record for ${transactionHash}`);
    if (isTerminalSettlementState(status.state)) return status;

    const observation = await this.reader.observe(transactionHash);
    const checkedAt = new Date();

    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt++) {
      const next = applyObservation(this.snapshotOf(status), observation, this.policy, checkedAt);
      const result = await this.statusRepo.update(
        { id: status.id, version: status.version },
        { ...next, version: status.version + 1 },
      );
      if (result.affected) {
        return { ...status, ...next, version: status.version + 1 } as TransactionSettlementStatus;
      }
      // Someone else wrote first: re-apply the same observation on top of
      // their result. applyObservation is monotonic, so nothing regresses.
      status = await this.statusRepo.findOneOrFail({ where: { id: status.id } });
    }
    this.logger.warn(`Settlement refresh for ${transactionHash} lost ${MAX_WRITE_ATTEMPTS} write races`);
    return status;
  }

  /** Settlement status for a trade; creates the record lazily from the trade's hash. */
  async getStatusForTrade(tradeId: string, refresh = true): Promise<SettlementStatusView> {
    let status = await this.statusRepo.findOne({
      where: { tradeId },
      order: { submittedAt: 'DESC' },
    });

    if (!status) {
      const trade = await this.tradeRepo.findOne({ where: { id: tradeId } });
      if (!trade) throw new NotFoundException(`Trade ${tradeId} not found`);
      if (!trade.transactionHash) {
        throw new NotFoundException(`Trade ${tradeId} has no submitted transaction`);
      }
      status = await this.recordSubmission(
        trade.transactionHash,
        trade.id,
        trade.executedAt ?? trade.createdAt ?? new Date(),
      );
    }

    if (refresh && this.isDueForRefresh(status)) {
      status = await this.refresh(status.transactionHash);
    }
    return this.toView(status);
  }

  /** Refreshes the oldest-checked non-terminal records; used by the scheduled job. */
  async refreshPending(limit = 50): Promise<number> {
    const pending = await this.statusRepo.find({
      where: { state: In([SettlementState.SUBMITTED, SettlementState.INCLUDED]) },
      order: { lastCheckedAt: 'ASC' },
      take: limit,
    });
    for (const status of pending) {
      try {
        await this.refresh(status.transactionHash);
      } catch (error) {
        this.logger.warn(`Settlement refresh failed for ${status.transactionHash}: ${(error as Error).message}`);
      }
    }
    return pending.length;
  }

  toView(status: TransactionSettlementStatus): SettlementStatusView {
    return {
      tradeId: status.tradeId ?? null,
      transactionHash: status.transactionHash,
      state: status.state,
      isFinal: status.state === SettlementState.FINAL,
      ledger: status.ledger ?? null,
      confirmations: ledgerConfirmations(status.ledger, status.latestLedgerSeen),
      requiredConfirmations: status.requiredConfirmations,
      submittedAt: iso(status.submittedAt) as string,
      includedAt: iso(status.includedAt),
      finalizedAt: iso(status.finalizedAt),
      failedAt: iso(status.failedAt),
      lastCheckedAt: iso(status.lastCheckedAt),
      lastCheckOutcome: status.lastCheckOutcome ?? null,
      lastCheckErrorCode: status.lastCheckErrorCode ?? null,
    };
  }

  private isDueForRefresh(status: TransactionSettlementStatus): boolean {
    if (isTerminalSettlementState(status.state)) return false;
    if (!status.lastCheckedAt) return true;
    return Date.now() - new Date(status.lastCheckedAt).getTime() >= SETTLEMENT_REFRESH_MIN_INTERVAL_MS;
  }

  private snapshotOf(status: TransactionSettlementStatus): SettlementSnapshot {
    return {
      state: status.state,
      ledger: status.ledger,
      latestLedgerSeen: status.latestLedgerSeen,
      includedAt: status.includedAt,
      finalizedAt: status.finalizedAt,
      failedAt: status.failedAt,
      lastCheckedAt: status.lastCheckedAt,
      lastCheckOutcome: status.lastCheckOutcome,
      lastCheckErrorCode: status.lastCheckErrorCode,
    };
  }
}

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { SettlementCheckOutcome, SettlementState } from './settlement-finality';

/**
 * Settlement progress of one submitted transaction (#1612). State only moves
 * forward (see settlement-finality.ts); `version` guards concurrent refreshes.
 */
@Entity('transaction_settlement_statuses')
@Index('uq_tss_transaction_hash', ['transactionHash'], { unique: true })
@Index('idx_tss_trade_id', ['tradeId'])
@Index('idx_tss_state_last_checked', ['state', 'lastCheckedAt'])
export class TransactionSettlementStatus {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'trade_id', type: 'uuid', nullable: true })
  tradeId?: string | null;

  @Column({ name: 'transaction_hash', type: 'varchar', length: 128 })
  transactionHash!: string;

  @Column({ type: 'varchar', length: 16, default: SettlementState.SUBMITTED })
  state!: SettlementState;

  /** Ledger the transaction was included in. */
  @Column({ type: 'integer', nullable: true })
  ledger?: number | null;

  /** Highest closed ledger observed while checking this transaction. */
  @Column({ name: 'latest_ledger_seen', type: 'integer', nullable: true })
  latestLedgerSeen?: number | null;

  @Column({ name: 'required_confirmations', type: 'integer' })
  requiredConfirmations!: number;

  @Column({ name: 'submitted_at', type: 'timestamptz' })
  submittedAt!: Date;

  @Column({ name: 'included_at', type: 'timestamptz', nullable: true })
  includedAt?: Date | null;

  @Column({ name: 'finalized_at', type: 'timestamptz', nullable: true })
  finalizedAt?: Date | null;

  @Column({ name: 'failed_at', type: 'timestamptz', nullable: true })
  failedAt?: Date | null;

  @Column({ name: 'last_checked_at', type: 'timestamptz', nullable: true })
  lastCheckedAt?: Date | null;

  @Column({ name: 'last_check_outcome', type: 'varchar', length: 16, nullable: true })
  lastCheckOutcome?: SettlementCheckOutcome | null;

  /** Stable, non-sensitive code for the last lookup failure (never raw error text). */
  @Column({ name: 'last_check_error_code', type: 'varchar', length: 64, nullable: true })
  lastCheckErrorCode?: string | null;

  @Column({ type: 'integer', default: 1 })
  version!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

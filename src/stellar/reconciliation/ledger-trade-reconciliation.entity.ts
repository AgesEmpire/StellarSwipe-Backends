import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum LedgerTradeMismatchType {
  /** Ledger operation has no matching recorded trade. */
  MISSING_TRADE = 'missing_trade',
  /** Recorded trade has no matching ledger operation. */
  MISSING_LEDGER_OPERATION = 'missing_ledger_operation',
  /** Trade and operation matched on ids but the amounts disagree. */
  AMOUNT_MISMATCH = 'amount_mismatch',
  /** Trade and operation matched on ids but the assets disagree. */
  ASSET_MISMATCH = 'asset_mismatch',
  /** Trade and operation matched on ids but the side disagrees. */
  SIDE_MISMATCH = 'side_mismatch',
  /** Trade and operation matched on ids but the ledger sequence disagrees. */
  LEDGER_MISMATCH = 'ledger_mismatch',
}

/**
 * Append-only record of one reconciliation mismatch between a ledger-confirmed
 * Stellar operation and the internal trade/position state (#1594).
 *
 * Ledger facts are never rewritten: this table only records what was observed.
 * Rows are deduplicated on (tx_hash, operation_id, mismatch_type) so re-running
 * reconciliation is idempotent.
 */
@Entity('ledger_trade_reconciliation_mismatches')
@Index('UQ_ledger_trade_recon_dedup', ['txHash', 'operationId', 'mismatchType'], {
  unique: true,
})
@Index('IDX_ledger_trade_recon_trade', ['tradeId', 'createdAt'])
export class LedgerTradeReconciliationMismatch {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'run_id', type: 'uuid' })
  runId!: string;

  @Column({ name: 'tx_hash', type: 'varchar', length: 128 })
  txHash!: string;

  /** Stable Stellar operation identifier (Horizon operation id / paging token). */
  @Column({ name: 'operation_id', type: 'varchar', length: 128 })
  operationId!: string;

  @Column({ name: 'trade_id', type: 'uuid', nullable: true })
  tradeId?: string | null;

  @Column({ name: 'position_id', type: 'uuid', nullable: true })
  positionId?: string | null;

  @Column({ name: 'mismatch_type', type: 'varchar', length: 64 })
  mismatchType!: LedgerTradeMismatchType;

  /** What the ledger reported, verbatim. Never mutated. */
  @Column({ name: 'ledger_snapshot', type: 'jsonb' })
  ledgerSnapshot!: Record<string, unknown>;

  /** What the internal trade/position state reported, verbatim. */
  @Column({ name: 'internal_snapshot', type: 'jsonb', nullable: true })
  internalSnapshot?: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  detail?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

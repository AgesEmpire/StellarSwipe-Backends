import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * Ledger of trade fills already applied to holdings. The primary key makes
 * replayed trade events a no-op.
 */
@Entity('portfolio_applied_trades')
export class PortfolioAppliedTrade {
  @PrimaryColumn({ name: 'idempotency_key', length: 200 })
  idempotencyKey!: string;

  @Column({ name: 'trade_id', length: 128 })
  tradeId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  /** Stable identifier of the upstream event that produced this fill. */
  @Index('UQ_portfolio_applied_trades_source_event_id', { unique: true })
  @Column({ name: 'source_event_id', length: 128, nullable: true })
  sourceEventId?: string | null;

  /** Reference to the execution record that produced this fill. */
  @Column({ name: 'execution_record_id', length: 128, nullable: true })
  executionRecordId?: string | null;

  @CreateDateColumn({ name: 'applied_at' })
  appliedAt!: Date;
}

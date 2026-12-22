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

  /** Stellar fill reference (Horizon operation / trade id) for this fill. */
  @Column({ name: 'stellar_fill_ref', length: 128, nullable: true })
  stellarFillRef?: string | null;

  /** Exact decimal quantity filled, stored as numeric(28,8). */
  @Column({ name: 'filled_quantity', type: 'decimal', precision: 28, scale: 8, nullable: true })
  filledQuantity?: string | null;

  /** Exact decimal price of this fill, stored as numeric(28,8). */
  @Column({ name: 'filled_price', type: 'decimal', precision: 28, scale: 8, nullable: true })
  filledPrice?: string | null;

  /** Exact decimal cost (quantity * price) of this fill, numeric(28,8). */
  @Column({ name: 'filled_cost', type: 'decimal', precision: 28, scale: 8, nullable: true })
  filledCost?: string | null;

  /** Position size remaining after this fill was applied, numeric(28,8). */
  @Column({ name: 'remaining_quantity', type: 'decimal', precision: 28, scale: 8, nullable: true })
  remainingQuantity?: string | null;

  /** Cost basis remaining after this fill was applied, numeric(28,8). */
  @Column({ name: 'remaining_cost_basis', type: 'decimal', precision: 28, scale: 8, nullable: true })
  remainingCostBasis?: string | null;

  @CreateDateColumn({ name: 'applied_at' })
  appliedAt!: Date;
}

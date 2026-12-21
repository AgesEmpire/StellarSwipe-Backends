import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Immutable, wallet-scoped quote snapshot captured during trade review (#1590).
 *
 * Rows are append-only: there is no update path and no updated_at column, so
 * history can never be mutated. A snapshot may be associated with a trade
 * intent (intentId) after the fact; the association is written once and the
 * snapshot's quote data is never rewritten.
 */
@Entity('quote_snapshots')
@Index('idx_quote_snapshots_wallet_created', ['walletAddress', 'createdAt'])
@Index('idx_quote_snapshots_intent', ['intentId'])
export class QuoteSnapshot {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Wallet the quote was captured for; every read is scoped to it. */
  @Column({ name: 'wallet_address', type: 'varchar', length: 128 })
  walletAddress!: string;

  /** Owning user, when the caller is authenticated. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId?: string | null;

  /** Trade intent this snapshot was associated with; null until associated. */
  @Column({ name: 'intent_id', type: 'uuid', nullable: true })
  intentId?: string | null;

  @Column({ name: 'base_asset', type: 'varchar', length: 100 })
  baseAsset!: string;

  @Column({ name: 'counter_asset', type: 'varchar', length: 100 })
  counterAsset!: string;

  @Column({ type: 'varchar', length: 8 })
  side!: 'buy' | 'sell';

  @Column({ type: 'decimal', precision: 24, scale: 8 })
  amount!: string;

  @Column({ type: 'decimal', precision: 24, scale: 8 })
  price!: string;

  @Column({ name: 'reference_price', type: 'decimal', precision: 24, scale: 8 })
  referencePrice!: string;

  @Column({ name: 'estimated_total', type: 'decimal', precision: 24, scale: 8 })
  estimatedTotal!: string;

  /** Platform fee for the quoted amount, in counter-asset units. */
  @Column({ name: 'platform_fee', type: 'decimal', precision: 24, scale: 8 })
  platformFee!: string;

  /** Network fee for the quoted amount, in XLM. */
  @Column({ name: 'network_fee_xlm', type: 'decimal', precision: 24, scale: 8 })
  networkFeeXlm!: string;

  @Column({ name: 'sufficient_liquidity', type: 'boolean', default: true })
  sufficientLiquidity!: boolean;

  /** Stable public ID of the market-data source that produced the quote. */
  @Column({ type: 'varchar', length: 64 })
  source!: string;

  /** When the source observed the market data. */
  @Column({ name: 'quoted_at', type: 'timestamptz' })
  quotedAt!: Date;

  /** When the snapshot was captured. */
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** After this instant the snapshot is stale and must not be used to trade. */
  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
}

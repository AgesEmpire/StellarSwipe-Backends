import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  QuoteSourceAttempt,
  QuoteSourceDetails,
  QuoteSide,
  TradeQuoteResponse,
} from '../trade-quote.service';

/**
 * Immutable record of the exact quote inputs and response used during a trade
 * review. Rows are append-only: the table has no updated_at or deleted_at
 * columns, so later quote changes never rewrite history.
 */
@Index('idx_quote_snapshot_owner_created', ['walletAddress', 'createdAt'])
@Index('idx_quote_snapshot_owner_intent', ['walletAddress', 'intentId'])
@Entity('trade_quote_snapshots')
export class QuoteSnapshot {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Authenticated owner of the snapshot (wallet address, or user id fallback). */
  @Column({ name: 'wallet_address', type: 'varchar', length: 100 })
  walletAddress!: string;

  /** Optional trade-review intent this snapshot belongs to. */
  @Column({ name: 'intent_id', type: 'varchar', length: 128, nullable: true })
  intentId?: string | null;

  @Column({ name: 'base_asset', type: 'varchar', length: 100 })
  baseAsset!: string;

  @Column({ name: 'counter_asset', type: 'varchar', length: 100 })
  counterAsset!: string;

  @Column({ name: 'side', type: 'varchar', length: 8 })
  side!: QuoteSide;

  @Column({ name: 'amount', type: 'varchar', length: 64 })
  amount!: string;

  @Column({ name: 'fee_amount', type: 'varchar', length: 64, default: '0' })
  feeAmount!: string;

  @Column({ name: 'price', type: 'varchar', length: 64 })
  price!: string;

  @Column({ name: 'reference_price', type: 'varchar', length: 64 })
  referencePrice!: string;

  @Column({ name: 'estimated_total', type: 'varchar', length: 64 })
  estimatedTotal!: string;

  @Column({ name: 'sufficient_liquidity', type: 'boolean' })
  sufficientLiquidity!: boolean;

  @Column({ name: 'quote_generated_at', type: 'varchar', length: 40 })
  quoteGeneratedAt!: string;

  @Column({ name: 'source_selected', type: 'varchar', length: 63 })
  sourceSelected!: string;

  @Column({ name: 'source_preferred', type: 'varchar', length: 63 })
  sourcePreferred!: string;

  @Column({ name: 'source_fallback', type: 'boolean', default: false })
  sourceFallback!: boolean;

  @Column({
    name: 'source_fallback_reason',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  sourceFallbackReason?: string | null;

  @Column({ name: 'source_quoted_at', type: 'varchar', length: 40 })
  sourceQuotedAt!: string;

  @Column({ name: 'source_attempts', type: 'jsonb', default: () => "'[]'" })
  sourceAttempts!: QuoteSourceAttempt[];

  /** Frozen copy of the quote response returned to the caller. */
  @Column({ name: 'response', type: 'jsonb' })
  response!: TradeQuoteResponse;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  /** Rebuild the public source details captured with the quote. */
  get source(): QuoteSourceDetails {
    return {
      selected: this.sourceSelected,
      preferred: this.sourcePreferred,
      fallback: this.sourceFallback,
      fallbackReason:
        (this.sourceFallbackReason as QuoteSourceDetails['fallbackReason']) ??
        null,
      quotedAt: this.sourceQuotedAt,
      attempts: this.sourceAttempts ?? [],
    };
  }
}

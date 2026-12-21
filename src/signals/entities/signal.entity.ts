import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
  OneToMany,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { CopiedPosition } from './copied-position.entity';

export enum SignalType {
  BUY = 'BUY',
  SELL = 'SELL',
}

/** Strategy/market category a signal belongs to; users may mute these (#1516). */
export enum SignalCategory {
  SCALP = 'SCALP',
  DAY_TRADE = 'DAY_TRADE',
  SWING = 'SWING',
  POSITION = 'POSITION',
  ARBITRAGE = 'ARBITRAGE',
  DEFI = 'DEFI',
  STABLECOIN = 'STABLECOIN',
}

export enum SignalStatus {
  ACTIVE = 'ACTIVE',
  CLOSED = 'CLOSED',
  EXPIRED = 'EXPIRED',
  CANCELLED = 'CANCELLED',
}

export enum SignalOutcome {
  PENDING = 'PENDING',
  TARGET_HIT = 'TARGET_HIT',
  STOP_LOSS_HIT = 'STOP_LOSS_HIT',
  EXPIRED = 'EXPIRED',
  MANUALLY_CLOSED = 'MANUALLY_CLOSED',
  CANCELLED = 'CANCELLED',
}

@Entity('signals')
@Index('UQ_signals_provider_source_revision', ['providerId', 'sourceRevisionId'], {
  unique: true,
  where: '"source_revision_id" IS NOT NULL',
})
export class Signal {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'provider_id', type: 'uuid' })
  providerId!: string;

  @ManyToOne(() => User, (user) => user.signals)
  @JoinColumn({ name: 'provider_id' })
  provider!: User;

  @Column({ name: 'base_asset', length: 100 })
  baseAsset!: string;

  @Column({ name: 'counter_asset', length: 100 })
  counterAsset!: string;

  @Column({
    type: 'enum',
    enum: SignalType,
  })
  type!: SignalType;

  @Column({
    type: 'enum',
    enum: SignalStatus,
    default: SignalStatus.ACTIVE,
  })
  status!: SignalStatus;

  @Column({ name: 'category', type: 'varchar', length: 32, nullable: true })
  category!: SignalCategory | null;

  @Column({
    type: 'enum',
    enum: SignalOutcome,
    default: SignalOutcome.PENDING,
  })
  outcome!: SignalOutcome;

  @Column({ name: 'entry_price', type: 'decimal', precision: 18, scale: 8 })
  entryPrice!: string;

  @Column({ name: 'target_price', type: 'decimal', precision: 18, scale: 8 })
  targetPrice!: string;

  @Column({
    name: 'stop_loss_price',
    type: 'decimal',
    precision: 18,
    scale: 8,
    nullable: true,
  })
  stopLossPrice!: string | null;

  @Column({
    name: 'current_price',
    type: 'decimal',
    precision: 18,
    scale: 8,
    nullable: true,
  })
  currentPrice!: string | null;

  @Column({
    name: 'close_price',
    type: 'decimal',
    precision: 18,
    scale: 8,
    nullable: true,
  })
  closePrice!: string | null;

  @Column({ name: 'copiers_count', type: 'int', default: 0 })
  copiersCount!: number;

  @Column({
    name: 'total_copied_volume',
    type: 'decimal',
    precision: 18,
    scale: 8,
    default: '0',
  })
  totalCopiedVolume!: string;

  @Column({ name: 'expires_at', type: 'timestamp with time zone' })
  expiresAt!: Date;

  /**
   * Server-side validity window in seconds, used to compute `expiresAt`
   * consistently in UTC (#1598).
   */
  @Column({ name: 'validity_window_seconds', type: 'int', nullable: true })
  validityWindowSeconds!: number | null;

  /**
   * True once the configured validity window has passed. Computed in UTC so
   * expiry is timezone-independent.
   */
  isExpired(now: Date = new Date()): boolean {
    if (!this.expiresAt) {
      return false;
    }
    return this.expiresAt.getTime() <= now.getTime();
  }

  /**
   * Marks the signal non-actionable when its validity window has elapsed.
   * Returns true when the signal transitioned to EXPIRED.
   */
  expireIfPastValidity(now: Date = new Date()): boolean {
    if (this.status !== SignalStatus.ACTIVE || !this.isExpired(now)) {
      return false;
    }
    this.status = SignalStatus.EXPIRED;
    this.outcome = SignalOutcome.EXPIRED;
    this.closedAt = now;
    return true;
  }

  @Column({
    name: 'grace_period_ends_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  gracePeriodEndsAt!: Date | null;

  @Column({
    name: 'closed_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  closedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  rationale!: string | null;

  @Column({ type: 'int', default: 50 })
  confidenceScore!: number;

  @Column({ name: 'is_premium', default: false })
  isPremium!: boolean;

  @Column({ name: 'premium_price', type: 'decimal', precision: 10, scale: 2, nullable: true })
  premiumPrice?: string;

  @Column({ name: 'premium_currency', length: 10, nullable: true })
  premiumCurrency?: string;

  @Column({ type: 'int', default: 0 })
  executedCount!: number;

  @Column({
    name: 'total_profit_loss',
    type: 'decimal',
    precision: 18,
    scale: 8,
    default: '0',
  })
  totalProfitLoss!: string;

  @Column({ type: 'decimal', precision: 5, scale: 2, default: 0 })
  successRate!: number;

  @Column({ type: 'jsonb', nullable: true })
  metadata!: Record<string, any> | null;

  @Column({ name: 'version', type: 'int', default: 1 })
  version!: number;

  /**
   * Upstream revision identifier supplied by the provider for this signal.
   * Combined with providerId it uniquely identifies a provider signal
   * revision so repeated deliveries of the same upstream revision are
   * deduplicated (#1597).
   */
  @Column({
    name: 'source_revision_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  sourceRevisionId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp with time zone' })
  updatedAt!: Date;

  @DeleteDateColumn({
    name: 'deleted_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  deletedAt!: Date | null;

  @OneToMany(() => CopiedPosition, (p) => p.signalId)
  copiedPositions?: CopiedPosition[];
  getAssetPair(): string {
    return `${this.baseAsset}/${this.counterAsset}`;
  }
}

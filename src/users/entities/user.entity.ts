import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  OneToMany,
  OneToOne,
  Index,
} from 'typeorm';
import { Signal } from '../../signals/entities/signal.entity';
import { Trade } from '../../trades/entities/trade.entity';
import { UserPreference } from './user-preference.entity';
import { Session } from './session.entity';
import { encryptedColumn } from '../../security/encrypted-column.transformer';
import { Internal } from '../../common/decorators';

export enum UserTier {
  BASIC = 'basic',
  SILVER = 'silver',
  GOLD = 'gold',
  PLATINUM = 'platinum',
}

export enum KycStatus {
  NONE = 'none',
  PENDING = 'pending',
  VERIFIED = 'verified',
  REJECTED = 'rejected',
}

export enum LocationSource {
  MANUAL = 'manual',
  IP = 'ip',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ unique: true })
  username!: string;

  /** Encrypted at rest — PII (email address). */
  @Column({ unique: true, nullable: true, transformer: encryptedColumn() })
  email?: string;

  /**
   * Keyed digest of the normalized email. `email` is encrypted with a random
   * IV, so lookups and uniqueness have to go through this column instead.
   */
  @Index('UQ_users_emailHash', { unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true, select: false })
  emailHash?: string;

  /** bcrypt hash — never the plaintext password. */
  @Column({ name: 'passwordHash', nullable: true, select: false })
  password?: string;

  @Column({ unique: true, nullable: true, length: 56 })
  walletAddress?: string;

  /** Encrypted at rest — PII (display name). Exposed as `name` by the API. */
  @Column({ nullable: true, length: 500, transformer: encryptedColumn() })
  displayName?: string;

  /** Encrypted at rest — PII (user bio). */
  @Column({ nullable: true, type: 'text', transformer: encryptedColumn() })
  bio?: string;

  @Column({ name: 'avatar_url', type: 'varchar', length: 2048, nullable: true })
  avatarUrl?: string;

  @Column({ default: true })
  isActive!: boolean;

  /** Set by admins via `PATCH /admin/users/:id/ban`. Banned users fail JWT auth. */
  @Column({ default: false })
  isBanned!: boolean;

  @Column({ name: 'email_verified', default: false })
  emailVerified!: boolean;

  @Column({
    type: 'enum',
    enum: UserTier,
    default: UserTier.BASIC,
  })
  tier!: UserTier;

  @Column({
    type: 'enum',
    enum: KycStatus,
    default: KycStatus.NONE,
  })
  kycStatus!: KycStatus;

  @Column({ default: 0 })
  reputationScore!: number;

  @Column({ default: 0, nullable: true })
  @Internal()
  internalRiskScore?: number;

  @Column({ name: 'referred_by', type: 'uuid', nullable: true })
  referredBy?: string;

  @Index('idx_users_referral_code')
  @Column({ name: 'referral_code', type: 'varchar', length: 8, nullable: true, unique: true })
  referralCode?: string;

  @Column({ type: 'timestamp', nullable: true })
  lastLoginAt?: Date;

  /** Approximate location derived from IP or set manually by the user. */
  @Column({ name: 'location', type: 'varchar', length: 255, nullable: true })
  location?: string;

  /** Tracks whether `location` was set manually or derived from IP. */
  @Column({
    name: 'location_source',
    type: 'enum',
    enum: LocationSource,
    nullable: true,
  })
  locationSource?: LocationSource;

  /** Profile boost window end; the user ranks first in discovery while this is in the future. */
  @Column({ name: 'boosted_until', type: 'timestamptz', nullable: true })
  boostedUntil?: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;

  @DeleteDateColumn()
  deletedAt?: Date;

  /** When a soft-deleted account becomes eligible for permanent removal. */
  @Column({ type: 'timestamp', nullable: true })
  scheduledDeletionAt?: Date | null;

  @OneToMany(() => Signal, (signal) => signal.provider)
  signals!: Signal[];

  @OneToMany(() => Trade, (trade) => trade.user)
  trades!: Trade[];

  @OneToOne(() => UserPreference, (preference) => preference.user, {
    cascade: true,
  })
  preference?: UserPreference;

  @OneToMany(() => Session, (session) => session.user, {
    cascade: true,
  })
  sessions!: Session[];
}

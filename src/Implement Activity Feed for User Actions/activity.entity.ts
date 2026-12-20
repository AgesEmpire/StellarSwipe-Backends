import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum ActivityType {
  TRADE_EXECUTED = 'TRADE_EXECUTED',
  SIGNAL_FOLLOWED = 'SIGNAL_FOLLOWED',
  SWIPE_RIGHT = 'SWIPE_RIGHT',
  SWIPE_LEFT = 'SWIPE_LEFT',
  FOLLOW_SIGNAL = 'FOLLOW_SIGNAL',
  UPDATE_SETTINGS = 'UPDATE_SETTINGS',
}

@Entity('activities')
export class Activity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'enum', enum: ActivityType })
  type: ActivityType;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, any>;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/**
 * Per-user activity-feed category preferences.
 *
 * Defaults: when a user has no row, every ActivityType is enabled
 * (see DEFAULT_ACTIVITY_FEED_CATEGORIES). Preferences only affect feed
 * reads; source Activity rows are never deleted or mutated.
 */
@Entity('activity_feed_preferences')
export class ActivityFeedPreference {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index({ unique: true })
  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'enum', enum: ActivityType, array: true, default: () => "'{}'" })
  enabledCategories: ActivityType[];

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  updatedAt: Date | null;
}

export const DEFAULT_ACTIVITY_FEED_CATEGORIES: ActivityType[] = Object.values(
  ActivityType,
);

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

/**
 * Allowlisted, display-only actor fields stored on activity-feed events.
 * These fields are for rendering only and must never be used for
 * authorization decisions.
 */
export const ACTOR_DISPLAY_SNAPSHOT_FIELDS = [
  'id',
  'username',
  'displayName',
  'avatarUrl',
] as const;

export type ActorDisplaySnapshotField =
  (typeof ACTOR_DISPLAY_SNAPSHOT_FIELDS)[number];

export type ActorDisplaySnapshot = Partial<
  Record<ActorDisplaySnapshotField, string | null>
>;

/**
 * Build an allowlisted actor display snapshot from an arbitrary actor object.
 * Any field not in ACTOR_DISPLAY_SNAPSHOT_FIELDS (e.g. email, password,
 * walletAddress, bio) is dropped.
 */
export function buildActorDisplaySnapshot(
  actor: Record<string, unknown> | null | undefined,
): ActorDisplaySnapshot | null {
  if (!actor) {
    return null;
  }
  const snapshot: ActorDisplaySnapshot = {};
  for (const field of ACTOR_DISPLAY_SNAPSHOT_FIELDS) {
    const value = actor[field];
    if (typeof value === 'string' || value === null) {
      snapshot[field] = value;
    }
  }
  return Object.keys(snapshot).length > 0 ? snapshot : null;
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

  /**
   * Allowlisted display-only snapshot of the actor at event time.
   * Never used for authorization decisions.
   */
  @Column({ type: 'jsonb', nullable: true })
  actorSnapshot: ActorDisplaySnapshot | null;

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

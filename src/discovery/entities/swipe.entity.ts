import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

export enum SwipeDirection {
  LIKE = 'like',
  DISLIKE = 'dislike',
  SUPER_LIKE = 'super_like',
}

/** A like or dislike by one user on another; at most one per pair. */
@Entity('swipes')
@Unique('UQ_swipes_swiper_target', ['swiperId', 'targetId'])
export class Swipe {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'swiper_id', type: 'uuid' })
  swiperId!: string;

  @Column({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @Column({ type: 'varchar', length: 10 })
  direction!: SwipeDirection;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;
}

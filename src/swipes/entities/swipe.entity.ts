import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum SwipeDirection {
  LIKE = 'like',
  DISLIKE = 'dislike',
}

@Entity('swipes')
@Index('uq_swipes_swiper_target', ['swiperId', 'targetId'], { unique: true })
export class Swipe {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'swiper_id', type: 'uuid' })
  swiperId!: string;

  @Column({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @Column({ type: 'varchar', length: 16 })
  direction!: SwipeDirection;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;
}

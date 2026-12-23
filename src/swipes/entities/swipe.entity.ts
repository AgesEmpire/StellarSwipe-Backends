import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

export enum SwipeDirection {
  LIKE = 'like',
  DISLIKE = 'dislike',
  SUPER_LIKE = 'super_like',
}

@Entity('swipes')
@Unique('UQ_swipes_swiper_target', ['swiperId', 'targetId'])
export class Swipe {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'swiper_id', type: 'uuid' })
  swiperId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'swiper_id' })
  swiper?: User;

  @Index('IDX_swipes_target_id')
  @Column({ name: 'target_id', type: 'uuid' })
  targetId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'target_id' })
  target?: User;

  @Column({ type: 'enum', enum: SwipeDirection, enumName: 'swipe_direction_enum' })
  direction!: SwipeDirection;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;
}

import {
  Check,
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

/** A mutual like. The pair is stored in sorted order so it can only exist once. */
@Entity('matches')
@Unique('UQ_matches_user_pair', ['userAId', 'userBId'])
@Check('CHK_matches_user_order', '"user_a_id" < "user_b_id"')
export class Match {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_a_id', type: 'uuid' })
  userAId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_a_id' })
  userA?: User;

  @Index('IDX_matches_user_b_id')
  @Column({ name: 'user_b_id', type: 'uuid' })
  userBId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_b_id' })
  userB?: User;

  /** Millisecond precision so pagination cursors (JS dates) match it exactly. */
  @CreateDateColumn({
    name: 'matched_at',
    type: 'timestamp with time zone',
    precision: 3,
  })
  matchedAt!: Date;
}

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('matches')
export class Match {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('idx_matches_user_a_id')
  @Column({ name: 'user_a_id', type: 'uuid' })
  userAId!: string;

  @Index('idx_matches_user_b_id')
  @Column({ name: 'user_b_id', type: 'uuid' })
  userBId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;

  /** Set when either user unmatches; a non-null value means archived. */
  @Column({
    name: 'unmatched_at',
    type: 'timestamp with time zone',
    nullable: true,
  })
  unmatchedAt?: Date | null;
}

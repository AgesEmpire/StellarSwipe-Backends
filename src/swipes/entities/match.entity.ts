import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('matches')
@Index('uq_matches_user_pair', ['userAId', 'userBId'], { unique: true })
export class Match {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /**
   * The pair is stored in lexicographic order so a mutual like always maps to
   * a single row, regardless of who swiped first.
   */
  @Column({ name: 'user_a_id', type: 'uuid' })
  userAId!: string;

  @Column({ name: 'user_b_id', type: 'uuid' })
  userBId!: string;

  @CreateDateColumn({ name: 'matched_at', type: 'timestamp with time zone' })
  matchedAt!: Date;
}

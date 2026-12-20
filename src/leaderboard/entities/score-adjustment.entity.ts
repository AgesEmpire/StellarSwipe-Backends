import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
  BeforeUpdate,
  BeforeRemove,
} from 'typeorm';
import { LeaderboardPeriod } from '../dto/leaderboard-query.dto';

/**
 * Immutable audit record for a manual provider leaderboard score adjustment.
 * Rows are written in the same transaction as the score update and can never
 * be updated or removed.
 */
@Entity('score_adjustments')
@Index('idx_score_adjustments_provider_period', ['providerId', 'period'])
export class ScoreAdjustment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'provider_id' })
  providerId: string;

  @Column({ type: 'enum', enum: LeaderboardPeriod })
  period: LeaderboardPeriod;

  @Column({ type: 'decimal', precision: 14, scale: 2 })
  delta: number;

  @Column({ name: 'previous_score', type: 'decimal', precision: 14, scale: 2 })
  previousScore: number;

  @Column({ name: 'new_score', type: 'decimal', precision: 14, scale: 2 })
  newScore: number;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'admin_id' })
  adminId: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @BeforeUpdate()
  preventUpdate() {
    throw new Error('Score adjustments are immutable and cannot be updated');
  }

  @BeforeRemove()
  preventRemove() {
    throw new Error('Score adjustments are immutable and cannot be deleted');
  }
}

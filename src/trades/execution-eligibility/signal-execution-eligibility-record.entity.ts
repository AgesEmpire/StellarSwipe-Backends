import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Immutable evidence of one signal execution eligibility decision (#1621).
 * Rows are only inserted: a retry adds a new attempt and never rewrites an
 * earlier one (enforced by a database trigger).
 */
@Entity('signal_execution_eligibility_records')
@Index('uq_seer_user_signal_attempt', ['userId', 'signalId', 'attempt'], { unique: true })
@Index('idx_seer_signal_id', ['signalId'])
@Index('idx_seer_trace_id', ['traceId'])
export class SignalExecutionEligibilityRecord {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'signal_id', type: 'uuid' })
  signalId!: string;

  /** 1 is the original decision; retries append 2, 3, ... */
  @Column({ type: 'integer' })
  attempt!: number;

  @Column({ name: 'trace_id', type: 'varchar', length: 64 })
  traceId!: string;

  @Column({ name: 'rule_version', type: 'varchar', length: 64 })
  ruleVersion!: string;

  @Column({ name: 'decided_at', type: 'timestamptz' })
  decidedAt!: Date;

  @Column({ type: 'boolean' })
  eligible!: boolean;

  @Column({ name: 'reason_codes', type: 'jsonb' })
  reasonCodes!: string[];

  @Column({ name: 'failed_check', type: 'varchar', length: 64, nullable: true })
  failedCheck?: string | null;

  /** Allowlisted, non-secret inputs used by the decision. */
  @Column({ type: 'jsonb' })
  inputs!: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

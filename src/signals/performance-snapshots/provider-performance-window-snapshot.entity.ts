import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  CreateDateColumn,
} from 'typeorm';
import { SnapshotWindowType } from './snapshot-window';
import { PROVIDER_PERFORMANCE_METRIC_VERSION } from './provider-performance-version';

/**
 * Historical provider performance summary for one explicit UTC window
 * (#1620). Exactly one row exists per provider/window type/window start/
 * metric version; regeneration of the same version updates that row in
 * place, while a new calculation version appends a new row and keeps the
 * historical result interpretable (#1595).
 */
@Entity('provider_performance_window_snapshots')
@Index(
  'UQ_provider_perf_window_version',
  ['providerId', 'windowType', 'windowStart', 'metricVersion'],
  { unique: true },
)
@Check('CHK_provider_perf_window_bounds', '"window_end" > "window_start"')
@Check(
  'CHK_provider_perf_window_as_of',
  '"as_of" >= "window_start" AND "as_of" <= "window_end"',
)
export class ProviderPerformanceWindowSnapshot {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'provider_id', type: 'uuid' })
  providerId!: string;

  @Column({ name: 'window_type', type: 'varchar', length: 8 })
  windowType!: SnapshotWindowType;

  /** Inclusive UTC start of the window. */
  @Column({ name: 'window_start', type: 'timestamptz' })
  windowStart!: Date;

  /** Exclusive UTC end of the window. */
  @Column({ name: 'window_end', type: 'timestamptz' })
  windowEnd!: Date;

  /**
   * Data cut-off: activity in [windowStart, asOf) is included. Clamped to
   * windowEnd, so a finished window always stores asOf = windowEnd.
   */
  @Column({ name: 'as_of', type: 'timestamptz' })
  asOf!: Date;

  /** True once asOf has reached windowEnd; the row is then final. */
  @Column({ name: 'is_complete', type: 'boolean', default: false })
  isComplete!: boolean;

  /** Aggregation logic version that produced the metrics in this row. */
  @Column({
    name: 'metric_version',
    type: 'varchar',
    length: 16,
    default: PROVIDER_PERFORMANCE_METRIC_VERSION,
  })
  metricVersion!: string;

  @Column({ name: 'signals_published', type: 'int', default: 0 })
  signalsPublished!: number;

  @Column({ name: 'signals_resolved', type: 'int', default: 0 })
  signalsResolved!: number;

  @Column({ name: 'successful_signals', type: 'int', default: 0 })
  successfulSignals!: number;

  @Column({ name: 'failed_signals', type: 'int', default: 0 })
  failedSignals!: number;

  @Column({ name: 'expired_signals', type: 'int', default: 0 })
  expiredSignals!: number;

  @Column({ name: 'manually_closed_signals', type: 'int', default: 0 })
  manuallyClosedSignals!: number;

  /** successful / resolved, 0–1. */
  @Column({ name: 'success_rate', type: 'decimal', precision: 7, scale: 4, default: 0 })
  successRate!: string;

  @Column({ name: 'avg_return_pct', type: 'decimal', precision: 14, scale: 4, nullable: true })
  avgReturnPct!: string | null;

  @Column({ name: 'best_return_pct', type: 'decimal', precision: 14, scale: 4, nullable: true })
  bestReturnPct!: string | null;

  @Column({ name: 'worst_return_pct', type: 'decimal', precision: 14, scale: 4, nullable: true })
  worstReturnPct!: string | null;

  @Column({ name: 'total_copiers', type: 'int', default: 0 })
  totalCopiers!: number;

  @CreateDateColumn({ name: 'generated_at', type: 'timestamptz' })
  generatedAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

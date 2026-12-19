import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #1620: provider performance snapshots stored per explicit UTC window.
 * The unique (provider, window type, window start) index makes generation
 * idempotent; CHECK constraints keep window and as-of boundaries valid.
 */
export class CreateProviderPerformanceWindowSnapshots20261218120000 implements MigrationInterface {
  name = 'CreateProviderPerformanceWindowSnapshots20261218120000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "provider_performance_window_snapshots" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "provider_id" uuid NOT NULL,
        "window_type" varchar(8) NOT NULL,
        "window_start" timestamptz NOT NULL,
        "window_end" timestamptz NOT NULL,
        "as_of" timestamptz NOT NULL,
        "is_complete" boolean NOT NULL DEFAULT false,
        "signals_published" int NOT NULL DEFAULT 0,
        "signals_resolved" int NOT NULL DEFAULT 0,
        "successful_signals" int NOT NULL DEFAULT 0,
        "failed_signals" int NOT NULL DEFAULT 0,
        "expired_signals" int NOT NULL DEFAULT 0,
        "manually_closed_signals" int NOT NULL DEFAULT 0,
        "success_rate" decimal(7,4) NOT NULL DEFAULT 0,
        "avg_return_pct" decimal(14,4) NULL,
        "best_return_pct" decimal(14,4) NULL,
        "worst_return_pct" decimal(14,4) NULL,
        "total_copiers" int NOT NULL DEFAULT 0,
        "generated_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_provider_perf_window_type" CHECK ("window_type" IN ('day', 'week', 'month')),
        CONSTRAINT "CHK_provider_perf_window_bounds" CHECK ("window_end" > "window_start"),
        CONSTRAINT "CHK_provider_perf_window_as_of" CHECK ("as_of" >= "window_start" AND "as_of" <= "window_end")
      )`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_provider_perf_window"
        ON "provider_performance_window_snapshots" ("provider_id", "window_type", "window_start")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_provider_perf_window"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "provider_performance_window_snapshots"`);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #1612 transaction_settlement_statuses
 * #1616 webhook_deliveries.replayOfDeliveryId (+ one in-flight replay per original),
 *       webhook_replay_audits.accessBasis
 * #1621 signal_execution_eligibility_records (append-only)
 */
export class SettlementStatusWebhookReplayEligibilityEvidence20261218100000
  implements MigrationInterface
{
  name = 'SettlementStatusWebhookReplayEligibilityEvidence20261218100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // ── #1612 ────────────────────────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "transaction_settlement_statuses" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "trade_id" uuid,
        "transaction_hash" varchar(128) NOT NULL,
        "state" varchar(16) NOT NULL DEFAULT 'submitted',
        "ledger" integer,
        "latest_ledger_seen" integer,
        "required_confirmations" integer NOT NULL,
        "submitted_at" TIMESTAMPTZ NOT NULL,
        "included_at" TIMESTAMPTZ,
        "finalized_at" TIMESTAMPTZ,
        "failed_at" TIMESTAMPTZ,
        "last_checked_at" TIMESTAMPTZ,
        "last_check_outcome" varchar(16),
        "last_check_error_code" varchar(64),
        "version" integer NOT NULL DEFAULT 1,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_transaction_settlement_statuses_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_tss_state" CHECK ("state" IN ('submitted', 'included', 'final', 'failed'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_tss_transaction_hash"
      ON "transaction_settlement_statuses" ("transaction_hash")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_tss_trade_id"
      ON "transaction_settlement_statuses" ("trade_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_tss_state_last_checked"
      ON "transaction_settlement_statuses" ("state", "last_checked_at")
    `);

    // ── #1616 ────────────────────────────────────────────────────────────────
    if (await queryRunner.hasTable('webhook_deliveries')) {
      await queryRunner.query(`
        ALTER TABLE "webhook_deliveries"
        ADD COLUMN IF NOT EXISTS "replayOfDeliveryId" uuid
      `);
      await queryRunner.query(`
        CREATE INDEX IF NOT EXISTS "IDX_webhook_deliveries_replayOfDeliveryId"
        ON "webhook_deliveries" ("replayOfDeliveryId")
      `);
      // At most one in-flight replay per original delivery; closes the race
      // between concurrent replay requests.
      await queryRunner.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "UQ_webhook_deliveries_inflight_replay"
        ON "webhook_deliveries" ("replayOfDeliveryId")
        WHERE "replayOfDeliveryId" IS NOT NULL AND "status" IN ('pending', 'failed')
      `);
    }
    if (await queryRunner.hasTable('webhook_replay_audits')) {
      await queryRunner.query(`
        ALTER TABLE "webhook_replay_audits"
        ADD COLUMN IF NOT EXISTS "accessBasis" varchar(20)
      `);
    }

    // ── #1621 ────────────────────────────────────────────────────────────────
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "signal_execution_eligibility_records" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL,
        "signal_id" uuid NOT NULL,
        "attempt" integer NOT NULL,
        "trace_id" varchar(64) NOT NULL,
        "rule_version" varchar(64) NOT NULL,
        "decided_at" TIMESTAMPTZ NOT NULL,
        "eligible" boolean NOT NULL,
        "reason_codes" jsonb NOT NULL,
        "failed_check" varchar(64),
        "inputs" jsonb NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_signal_execution_eligibility_records_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_seer_attempt" CHECK ("attempt" >= 1)
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_seer_user_signal_attempt"
      ON "signal_execution_eligibility_records" ("user_id", "signal_id", "attempt")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_seer_signal_id"
      ON "signal_execution_eligibility_records" ("signal_id")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_seer_trace_id"
      ON "signal_execution_eligibility_records" ("trace_id")
    `);
    // Evidence is immutable: retries append, nothing updates or deletes.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION signal_execution_eligibility_records_immutable()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'signal_execution_eligibility_records are immutable';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS "trg_seer_immutable" ON "signal_execution_eligibility_records"
    `);
    await queryRunner.query(`
      CREATE TRIGGER "trg_seer_immutable"
      BEFORE UPDATE OR DELETE ON "signal_execution_eligibility_records"
      FOR EACH ROW EXECUTE FUNCTION signal_execution_eligibility_records_immutable()
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_seer_immutable" ON "signal_execution_eligibility_records"`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS signal_execution_eligibility_records_immutable()`);
    await queryRunner.query(`DROP TABLE IF EXISTS "signal_execution_eligibility_records"`);

    await queryRunner.query(`ALTER TABLE IF EXISTS "webhook_replay_audits" DROP COLUMN IF EXISTS "accessBasis"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_webhook_deliveries_inflight_replay"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_webhook_deliveries_replayOfDeliveryId"`);
    await queryRunner.query(
      `ALTER TABLE IF EXISTS "webhook_deliveries" DROP COLUMN IF EXISTS "replayOfDeliveryId"`,
    );

    await queryRunner.query(`DROP TABLE IF EXISTS "transaction_settlement_statuses"`);
  }
}

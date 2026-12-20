import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creates the `notifications` table, which later migrations alter but none
 * created. Timestamped ahead of those so fresh databases migrate cleanly; it is
 * a no-op where the table already exists.
 */
export class CreateNotificationsTable20261018050000 implements MigrationInterface {
  name = 'CreateNotificationsTable20261018050000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('notifications')) return;

    await queryRunner.query(`
      CREATE TYPE "notifications_channel_enum" AS ENUM ('email', 'in_app', 'push', 'both')`);
    await queryRunner.query(`
      CREATE TYPE "notifications_status_enum" AS ENUM ('pending', 'sent', 'failed', 'read')`);
    await queryRunner.query(`
      CREATE TABLE "notifications" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL,
        "type" varchar(100) NOT NULL,
        "channel" "notifications_channel_enum" NOT NULL DEFAULT 'in_app',
        "title" varchar(255) NOT NULL,
        "message" text NOT NULL,
        "metadata" jsonb NULL,
        "status" "notifications_status_enum" NOT NULL DEFAULT 'pending',
        "sent_at" timestamp NULL,
        "error_message" text NULL,
        "read_at" timestamp NULL,
        "event_id" varchar(255) NULL,
        "priority" varchar(20) NOT NULL DEFAULT 'urgent',
        "digested_at" timestamp NULL,
        "created_at" timestamp NOT NULL DEFAULT now(),
        "updated_at" timestamp NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      CREATE INDEX "idx_notifications_user_id" ON "notifications" ("user_id")`);
    await queryRunner.query(`
      CREATE INDEX "idx_notifications_user_read" ON "notifications" ("user_id", "status")`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "idx_notifications_event_id"
        ON "notifications" ("event_id") WHERE "event_id" IS NOT NULL`);
    await queryRunner.query(`
      CREATE INDEX "idx_notifications_digest_lookup"
        ON "notifications" ("user_id", "priority", "digested_at")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "notifications"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "notifications_status_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "notifications_channel_enum"`);
  }
}

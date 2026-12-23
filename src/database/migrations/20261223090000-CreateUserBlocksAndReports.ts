import { MigrationInterface, QueryRunner } from 'typeorm';

/** User blocks (hidden from discovery in both directions) and user reports. */
export class CreateUserBlocksAndReports20261223090000 implements MigrationInterface {
  name = 'CreateUserBlocksAndReports20261223090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_blocks" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "blocker_id" uuid NOT NULL,
        "blocked_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_user_blocks_blocker_blocked" UNIQUE ("blocker_id", "blocked_id"),
        CONSTRAINT "FK_user_blocks_blocker" FOREIGN KEY ("blocker_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_blocks_blocked" FOREIGN KEY ("blocked_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_blocks_blocked_id"
        ON "user_blocks" ("blocked_id")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "user_reports" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "reporter_id" uuid NOT NULL,
        "reported_user_id" uuid NOT NULL,
        "reason" varchar(500) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "FK_user_reports_reporter" FOREIGN KEY ("reporter_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_user_reports_reported" FOREIGN KEY ("reported_user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_user_reports_reported_user_id"
        ON "user_reports" ("reported_user_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "user_reports"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "user_blocks"`);
  }
}

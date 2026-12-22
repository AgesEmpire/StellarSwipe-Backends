import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pagination cursors carry JS dates, which have millisecond precision. Store the
 * sort columns at the same precision so that no row is skipped or repeated
 * between pages (#1730).
 */
export class SetCursorTimestampPrecision20261221090000 implements MigrationInterface {
  name = 'SetCursorTimestampPrecision20261221090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "matches" ALTER COLUMN "matched_at" TYPE timestamptz(3)`,
    );
    await queryRunner.query(
      `ALTER TABLE "notifications" ALTER COLUMN "created_at" TYPE timestamp(3)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notifications" ALTER COLUMN "created_at" TYPE timestamp`,
    );
    await queryRunner.query(
      `ALTER TABLE "matches" ALTER COLUMN "matched_at" TYPE timestamptz`,
    );
  }
}

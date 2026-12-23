import { MigrationInterface, QueryRunner } from 'typeorm';

/** Grace-period timestamp for account deletion (#1749). */
export class AddScheduledDeletionAtToUsers20261223090000 implements MigrationInterface {
  name = 'AddScheduledDeletionAtToUsers20261223090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "scheduledDeletionAt" TIMESTAMP`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "scheduledDeletionAt"`,
    );
  }
}

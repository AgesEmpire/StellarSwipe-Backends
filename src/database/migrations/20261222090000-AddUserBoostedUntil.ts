import { MigrationInterface, QueryRunner } from 'typeorm';

/** #1753: profile boost window. A user is boosted while `boosted_until` is in the future. */
export class AddUserBoostedUntil20261222090000 implements MigrationInterface {
  name = 'AddUserBoostedUntil20261222090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "boosted_until" timestamptz NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "boosted_until"`);
  }
}

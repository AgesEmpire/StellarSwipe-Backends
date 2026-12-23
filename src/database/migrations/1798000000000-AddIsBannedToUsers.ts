import { MigrationInterface, QueryRunner } from 'typeorm';

/** Admin ban flag on `users` (#1726). Existing users start unbanned. */
export class AddIsBannedToUsers1798000000000 implements MigrationInterface {
  name = 'AddIsBannedToUsers1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "isBanned" boolean NOT NULL DEFAULT false
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "isBanned"`);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Soft-deleted chat messages keep their row (so history and cursors stay stable)
 * and only get a deletion timestamp. Their content is replaced with a placeholder
 * when the author deletes them (#1755).
 */
export class AddDeletedAtToMessages20261223090000 implements MigrationInterface {
  name = 'AddDeletedAtToMessages20261223090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "messages" ADD COLUMN "deleted_at" timestamptz(3)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN "deleted_at"`);
  }
}

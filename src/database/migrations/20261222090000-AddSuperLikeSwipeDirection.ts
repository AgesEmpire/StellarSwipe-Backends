import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Super likes: adds the `super_like` swipe direction. The swipes table is either
 * the enum-typed one (#1655) or the varchar(10) one (#1661), depending on which
 * migration created it first, so the enum is only altered when it exists.
 */
export class AddSuperLikeSwipeDirection20261222090000 implements MigrationInterface {
  name = 'AddSuperLikeSwipeDirection20261222090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'swipe_direction_enum') THEN
          ALTER TYPE "swipe_direction_enum" ADD VALUE IF NOT EXISTS 'super_like';
        END IF;
      END
      $$`);
  }

  /** Postgres cannot drop an enum value, so only the rows using it are removed. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "swipes" WHERE "direction" = 'super_like'`);
  }
}

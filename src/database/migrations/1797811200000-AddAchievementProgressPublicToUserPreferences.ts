import { MigrationInterface, QueryRunner } from 'typeorm';

/** The UserPreference entity maps this column, but no migration created it. */
export class AddAchievementProgressPublicToUserPreferences1797811200000 implements MigrationInterface {
  name = 'AddAchievementProgressPublicToUserPreferences1797811200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "user_preferences"
        ADD COLUMN IF NOT EXISTS "achievement_progress_public" boolean NOT NULL DEFAULT true
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "user_preferences" DROP COLUMN IF EXISTS "achievement_progress_public"
    `);
  }
}

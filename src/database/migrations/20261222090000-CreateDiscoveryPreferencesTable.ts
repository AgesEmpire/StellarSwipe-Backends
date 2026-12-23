import { MigrationInterface, QueryRunner } from 'typeorm';

/** Per-user discovery filters, plus the candidate gender they filter on. */
export class CreateDiscoveryPreferencesTable20261222090000 implements MigrationInterface {
  name = 'CreateDiscoveryPreferencesTable20261222090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "discovery_preferences" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL,
        "age_min" integer NOT NULL DEFAULT 18,
        "age_max" integer NULL,
        "max_distance" double precision NULL,
        "gender" varchar(20) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_discovery_preferences_user" UNIQUE ("user_id"),
        CONSTRAINT "FK_discovery_preferences_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "CHK_discovery_preferences_ages" CHECK (
          "age_min" BETWEEN 18 AND 120
          AND ("age_max" IS NULL OR "age_max" BETWEEN "age_min" AND 120))
      )`);

    await queryRunner.query(`
      ALTER TABLE "discovery_profiles"
        ADD COLUMN IF NOT EXISTS "gender" varchar(20) NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "discovery_profiles" DROP COLUMN IF EXISTS "gender"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "discovery_preferences"`);
  }
}

import { MigrationInterface, QueryRunner } from 'typeorm';

/** #1661: discovery profiles and the swipes that exclude them from the deck. */
export class CreateDiscoveryTables20261220090000 implements MigrationInterface {
  name = 'CreateDiscoveryTables20261220090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "discovery_profiles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL,
        "birth_date" date NOT NULL,
        "latitude" double precision NULL,
        "longitude" double precision NULL,
        "interests" text[] NOT NULL DEFAULT '{}',
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_discovery_profiles_user" UNIQUE ("user_id"),
        CONSTRAINT "FK_discovery_profiles_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_discovery_profiles_birth_date"
        ON "discovery_profiles" ("birth_date")`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "swipes" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "swiper_id" uuid NOT NULL,
        "target_id" uuid NOT NULL,
        "direction" varchar(10) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_swipes_swiper_target" UNIQUE ("swiper_id", "target_id")
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "swipes"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_discovery_profiles_birth_date"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "discovery_profiles"`);
  }
}

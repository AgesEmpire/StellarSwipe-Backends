import { MigrationInterface, QueryRunner } from 'typeorm';

const INTERESTS = [
  'Art',
  'Books',
  'Cooking',
  'Crypto',
  'Cycling',
  'Dancing',
  'DeFi',
  'Fashion',
  'Fitness',
  'Food',
  'Gaming',
  'Hiking',
  'Investing',
  'Movies',
  'Music',
  'NFTs',
  'Outdoors',
  'Pets',
  'Photography',
  'Reading',
  'Running',
  'Sports',
  'Startups',
  'Technology',
  'Trading',
  'Travel',
  'Volunteering',
  'Wellness',
  'Writing',
  'Yoga',
];

export class CreateInterestsLocationsPhotosMatches1797811200000 implements MigrationInterface {
  name = 'CreateInterestsLocationsPhotosMatches1797811200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS postgis`);

    await queryRunner.query(`
      CREATE TABLE "interests" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "slug" varchar(50) NOT NULL UNIQUE,
        "name" varchar(50) NOT NULL
      )
    `);
    await queryRunner.query(
      `INSERT INTO "interests" ("slug", "name")
       SELECT lower(name), name FROM unnest($1::text[]) AS name`,
      [INTERESTS],
    );

    await queryRunner.query(`
      CREATE TABLE "user_interests" (
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "interest_id" uuid NOT NULL REFERENCES "interests"("id") ON DELETE CASCADE,
        PRIMARY KEY ("user_id", "interest_id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_user_interests_interest_id" ON "user_interests" ("interest_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "user_locations" (
        "user_id" uuid PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
        "location" geography(Point, 4326) NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_user_locations_location" ON "user_locations" USING GIST ("location")`,
    );

    await queryRunner.query(`
      CREATE TABLE "user_photos" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "storage_path" varchar(255) NOT NULL,
        "mime_type" varchar(50) NOT NULL,
        "position" integer NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_user_photos_user_position" ON "user_photos" ("user_id", "position")`,
    );

    await queryRunner.query(`
      CREATE TABLE "matches" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "user_a_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "user_b_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "unmatched_at" timestamptz
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_matches_user_a_id" ON "matches" ("user_a_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_matches_user_b_id" ON "matches" ("user_b_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // The postgis extension is left installed; other objects may rely on it.
    await queryRunner.query(`DROP TABLE "matches"`);
    await queryRunner.query(`DROP TABLE "user_photos"`);
    await queryRunner.query(`DROP TABLE "user_locations"`);
    await queryRunner.query(`DROP TABLE "user_interests"`);
    await queryRunner.query(`DROP TABLE "interests"`);
  }
}

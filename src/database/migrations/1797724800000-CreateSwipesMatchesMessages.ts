import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - #1655: swipes, and the matches created from mutual likes
 * - #1657: chat messages within a match
 */
export class CreateSwipesMatchesMessages1797724800000 implements MigrationInterface {
  name = 'CreateSwipesMatchesMessages1797724800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TYPE "swipe_direction_enum" AS ENUM ('like', 'dislike')`);
    await queryRunner.query(`
      CREATE TABLE "swipes" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "swiper_id" uuid NOT NULL,
        "target_id" uuid NOT NULL,
        "direction" "swipe_direction_enum" NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_swipes" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_swipes_swiper_target" UNIQUE ("swiper_id", "target_id"),
        CONSTRAINT "FK_swipes_swiper" FOREIGN KEY ("swiper_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_swipes_target" FOREIGN KEY ("target_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`CREATE INDEX "IDX_swipes_target_id" ON "swipes" ("target_id")`);

    await queryRunner.query(`
      CREATE TABLE "matches" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_a_id" uuid NOT NULL,
        "user_b_id" uuid NOT NULL,
        "matched_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_matches" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_matches_user_pair" UNIQUE ("user_a_id", "user_b_id"),
        CONSTRAINT "CHK_matches_user_order" CHECK ("user_a_id" < "user_b_id"),
        CONSTRAINT "FK_matches_user_a" FOREIGN KEY ("user_a_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_matches_user_b" FOREIGN KEY ("user_b_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`CREATE INDEX "IDX_matches_user_b_id" ON "matches" ("user_b_id")`);

    await queryRunner.query(`
      CREATE TABLE "messages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "match_id" uuid NOT NULL,
        "sender_id" uuid NOT NULL,
        "content" text NOT NULL,
        "created_at" timestamptz(3) NOT NULL DEFAULT now(),
        CONSTRAINT "PK_messages" PRIMARY KEY ("id"),
        CONSTRAINT "FK_messages_match" FOREIGN KEY ("match_id")
          REFERENCES "matches"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_messages_sender" FOREIGN KEY ("sender_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(`
      CREATE INDEX "IDX_messages_match_created" ON "messages" ("match_id", "created_at", "id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "messages"`);
    await queryRunner.query(`DROP TABLE "matches"`);
    await queryRunner.query(`DROP TABLE "swipes"`);
    await queryRunner.query(`DROP TYPE "swipe_direction_enum"`);
  }
}

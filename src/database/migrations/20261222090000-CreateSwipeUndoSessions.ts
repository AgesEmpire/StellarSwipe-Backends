import { MigrationInterface, QueryRunner } from 'typeorm';

/** #1754: one swipe undo per authenticated session. */
export class CreateSwipeUndoSessions20261222090000 implements MigrationInterface {
  name = 'CreateSwipeUndoSessions20261222090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "swipe_undo_sessions" (
        "session_id" varchar(64) PRIMARY KEY,
        "user_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "FK_swipe_undo_sessions_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "swipe_undo_sessions"`);
  }
}

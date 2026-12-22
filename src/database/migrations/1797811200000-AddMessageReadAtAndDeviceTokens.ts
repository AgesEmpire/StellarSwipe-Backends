import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - #1735: `messages.read_at` for read receipts
 * - #1738: `device_tokens` for FCM push notifications
 */
export class AddMessageReadAtAndDeviceTokens1797811200000 implements MigrationInterface {
  name = 'AddMessageReadAtAndDeviceTokens1797811200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "messages" ADD COLUMN "read_at" timestamptz(3) NULL`,
    );
    await queryRunner.query(`
      CREATE TABLE "device_tokens" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "token" character varying(4096) NOT NULL,
        "platform" character varying(10) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_device_tokens" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_device_tokens_token" UNIQUE ("token"),
        CONSTRAINT "FK_device_tokens_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "IDX_device_tokens_user_id" ON "device_tokens" ("user_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "device_tokens"`);
    await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN "read_at"`);
  }
}

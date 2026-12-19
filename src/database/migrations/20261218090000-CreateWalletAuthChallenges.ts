import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * - #1613: wallet sign-in challenges are bound to a Stellar network
 * - #1614: challenges are persisted so they can be consumed atomically and
 *   swept by a bounded scheduled cleanup once expired
 */
export class CreateWalletAuthChallenges20261218090000 implements MigrationInterface {
  name = 'CreateWalletAuthChallenges20261218090000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "wallet_auth_challenges" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "public_key" varchar(56) NOT NULL,
        "nonce" varchar(64) NOT NULL,
        "network_name" varchar(32) NOT NULL,
        "network_passphrase" varchar(255) NOT NULL,
        "network_id" varchar(64) NOT NULL,
        "message" text NOT NULL,
        "issued_at" timestamptz NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "consumed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "CHK_wallet_auth_challenges_expiry" CHECK ("expires_at" > "issued_at")
      )`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_wallet_auth_challenges_nonce"
        ON "wallet_auth_challenges" ("nonce")`);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_wallet_auth_challenges_lookup"
        ON "wallet_auth_challenges" ("public_key", "network_id", "nonce")`);
    // Drives the cleanup sweep: oldest-expired first, bounded by LIMIT.
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_wallet_auth_challenges_expires_at"
        ON "wallet_auth_challenges" ("expires_at")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_wallet_auth_challenges_expires_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_wallet_auth_challenges_lookup"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_wallet_auth_challenges_nonce"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "wallet_auth_challenges"`);
  }
}

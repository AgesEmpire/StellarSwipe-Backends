import { MigrationInterface, QueryRunner } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { EncryptionService } from '../../security/encryption.service';
import { normalizeEmailForLookup } from '../../users/normalize-email';

/**
 * Brings the `users` table in line with the User entity:
 * - #1650 / #1651: password hash, and an email digest for lookup/uniqueness
 * - #1652 / #1653: avatar URL, plus entity columns no migration had created
 */
export class AddAuthAndProfileColumnsToUsers1797724800000 implements MigrationInterface {
  name = 'AddAuthAndProfileColumnsToUsers1797724800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Email accounts have no wallet; encrypted values outgrow the old lengths.
    await queryRunner.query(`
      ALTER TABLE "users"
        ALTER COLUMN "walletAddress" DROP NOT NULL,
        ALTER COLUMN "displayName" TYPE character varying(500),
        ALTER COLUMN "bio" TYPE text
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."users_tier_enum" AS ENUM('basic', 'silver', 'gold', 'platinum');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "public"."users_kycstatus_enum" AS ENUM('none', 'pending', 'verified', 'rejected');
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);

    // Schemas created by `synchronize` already have the hash under its old name.
    if (
      (await queryRunner.hasColumn('users', 'password')) &&
      !(await queryRunner.hasColumn('users', 'passwordHash'))
    ) {
      await queryRunner.query(`ALTER TABLE "users" RENAME COLUMN "password" TO "passwordHash"`);
    }

    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "passwordHash" character varying,
        ADD COLUMN IF NOT EXISTS "emailHash" character varying(64),
        ADD COLUMN IF NOT EXISTS "avatarUrl" character varying(2048),
        ADD COLUMN IF NOT EXISTS "email_verified" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "tier" "public"."users_tier_enum" NOT NULL DEFAULT 'basic',
        ADD COLUMN IF NOT EXISTS "kycStatus" "public"."users_kycstatus_enum" NOT NULL DEFAULT 'none',
        ADD COLUMN IF NOT EXISTS "internalRiskScore" integer DEFAULT 0
    `);

    await this.backfillEmailHashes(queryRunner);

    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_users_emailHash" ON "users" ("emailHash")
    `);
  }

  /**
   * Existing emails are encrypted, so their digests can only be computed here
   * with ENCRYPTION_KEY. If several accounts share an email, the oldest keeps
   * it and the others stay without a digest (no password login).
   */
  private async backfillEmailHashes(queryRunner: QueryRunner): Promise<void> {
    const rows: Array<{ id: string; email: string }> = await queryRunner.query(`
      SELECT "id", "email" FROM "users"
      WHERE "email" IS NOT NULL AND "emailHash" IS NULL
      ORDER BY "createdAt" ASC
    `);
    if (rows.length === 0) return;

    const encryption = new EncryptionService({
      get: (key: string) => process.env[key],
    } as unknown as ConfigService);
    const seen = new Set<string>();

    for (const { id, email } of rows) {
      const plaintext = encryption.isEncrypted(email) ? encryption.decrypt(email) : email;
      const [emailHash] = encryption.blindIndexes(normalizeEmailForLookup(plaintext));
      if (seen.has(emailHash)) continue;
      seen.add(emailHash);
      await queryRunner.query(`UPDATE "users" SET "emailHash" = $1 WHERE "id" = $2`, [emailHash, id]);
    }
  }

  /**
   * The widened column types and nullable wallet are kept: reverting them
   * would fail or lose data as soon as an email account exists.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "public"."UQ_users_emailHash"`);
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN IF EXISTS "internalRiskScore",
        DROP COLUMN IF EXISTS "kycStatus",
        DROP COLUMN IF EXISTS "tier",
        DROP COLUMN IF EXISTS "email_verified",
        DROP COLUMN IF EXISTS "avatarUrl",
        DROP COLUMN IF EXISTS "emailHash",
        DROP COLUMN IF EXISTS "passwordHash"
    `);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."users_kycstatus_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "public"."users_tier_enum"`);
  }
}

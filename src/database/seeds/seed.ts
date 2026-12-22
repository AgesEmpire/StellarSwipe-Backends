/**
 * Standalone seed entry-point.
 * Usage:  npm run seed
 */
import 'reflect-metadata';
import * as dotenv from 'dotenv';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { EncryptedColumnTransformer } from '../../security/encrypted-column.transformer';
import { EncryptionService } from '../../security/encryption.service';
import { collectEntities } from './collect-entities';
import { DEV_DATA_ENTITIES, DevDataSeed } from './dev-data.seed';
import { InitialRolesSeed } from './initial-roles.seed';
import { runSeeders, Seeder } from './seed.runner';

dotenv.config();

const isProduction = ['production', 'mainnet'].includes(
  process.env.NODE_ENV ?? '',
);

const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DATABASE_HOST || 'localhost',
  port: parseInt(process.env.DATABASE_PORT || '5432', 10),
  username: process.env.DATABASE_USER || 'postgres',
  password: process.env.DATABASE_PASSWORD || 'password',
  database: process.env.DATABASE_NAME || 'stellarswipe',
  entities: isProduction ? [] : collectEntities(DEV_DATA_ENTITIES),
  ssl: isProduction ? { rejectUnauthorized: false } : undefined,
});

async function tableExists(table: string): Promise<boolean> {
  const [{ exists }] = await AppDataSource.query(
    'SELECT to_regclass($1) IS NOT NULL AS "exists"',
    [table],
  );
  return exists;
}

async function main() {
  await AppDataSource.initialize();
  try {
    const seeders: Seeder[] = [];

    if (!isProduction) {
      EncryptedColumnTransformer.init(
        new EncryptionService(new ConfigService()),
      );
      if (!(await tableExists('users'))) {
        console.log(
          'No users table found, creating the tables needed for the seed data',
        );
        await AppDataSource.synchronize();
      }
    }
    // Only migrations create the roles table.
    if (isProduction || (await tableExists('roles'))) {
      seeders.push(new InitialRolesSeed());
    }
    if (!isProduction) {
      seeders.push(new DevDataSeed());
    }

    await runSeeders(AppDataSource, seeders);
    console.log('✅  All seeds completed successfully');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err) => {
  console.error('❌  Seed failed:', err);
  process.exit(1);
});

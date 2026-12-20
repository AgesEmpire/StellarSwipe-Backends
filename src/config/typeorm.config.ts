import { DataSource, DataSourceOptions } from 'typeorm';
import { config } from 'dotenv';
import { existsSync, readdirSync } from 'fs';
import { join, relative, sep } from 'path';

// Load environment variables
config();

const SRC_DIR = join(__dirname, '..');

/**
 * Entity files the migration CLI must not load: fixtures, prototypes whose
 * imports no longer resolve, and second mappings of a table that another
 * entity owns (two mappings of one table make the generated diff ambiguous).
 */
const IGNORED_ENTITY_PATHS = [
  'Dev-Sandbox-Env/',
  'privacy/fixtures/',
  'rewards-n-scoring/', // payouts, provider_earnings -> provider-rewards
  'ai-assistant/',
  'performance-profiling/performance-snapshot.entity',
  'audit-log/audit-log.entity', // audit_logs -> audit-log/entities
  'outbox/outbox-event.entity', // outbox_events -> events/outbox
  'events/entities/outbox-event.entity', // outbox_events -> events/outbox
  'compliance/transaction-limits/entities/transaction-limit.entity', // transaction_limits -> risk/velocity
];

/** Prototype directories contain spaces in their names and are not part of the app. */
function findEntityFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name.includes(' ') ? [] : findEntityFiles(path);
    }

    const name = relative(SRC_DIR, path).split(sep).join('/');
    const isEntity = /\.entity\.(ts|js)$/.test(entry.name);
    return isEntity && !IGNORED_ENTITY_PATHS.some((ignored) => name.startsWith(ignored))
      ? [path]
      : [];
  });
}

/**
 * Only commands that compare entities with the database need the entities.
 * Running or reverting migrations does not, and the production image ships
 * the migrations without the rest of `src/`.
 */
const needsEntities = !process.argv.some((arg) =>
  ['migration:run', 'migration:revert', 'migration:show'].includes(arg),
);

export const typeormConfig: DataSourceOptions = {
  type: 'postgres',
  host: process.env.DATABASE_HOST || 'localhost',
  port: parseInt(process.env.DATABASE_PORT || '5432', 10),
  username: process.env.DATABASE_USER || 'postgres',
  password: process.env.DATABASE_PASSWORD || 'password',
  database: process.env.DATABASE_NAME || 'stellarswipe',
  entities: needsEntities ? findEntityFiles(SRC_DIR) : [],
  // Migration files start with their timestamp; helpers and specs do not.
  migrations: [join(__dirname, '..', 'database', 'migrations', '[0-9]*{.ts,.js}')],
  synchronize: false, // Always false for migrations
  logging: process.env.DATABASE_LOGGING === 'true',
  ssl:
    process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'mainnet'
      ? {
        rejectUnauthorized: false,
      }
      : undefined,
};

const dataSource = new DataSource(typeormConfig);

export default dataSource;

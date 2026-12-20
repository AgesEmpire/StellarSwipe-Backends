import { registerAs } from '@nestjs/config';
import { PoolOptions } from 'pg';
import { Counter, Gauge, Histogram, register } from 'prom-client';

/**
 * Bounded-label database pool metrics.
 *
 * Labels are restricted to a small, fixed set of values (pool name and
 * outcome) so cardinality stays bounded. SQL text, parameters and customer
 * identifiers are never used as labels or logged.
 */
export const DB_POOL_WAIT_DURATION_METRIC = 'db_pool_wait_duration_seconds';
export const DB_POOL_UTILIZATION_METRIC = 'db_pool_utilization_ratio';
export const DB_POOL_ACQUIRE_TOTAL_METRIC = 'db_pool_acquire_total';

const POOL_LABELS = ['pool'] as const;
const ACQUIRE_LABELS = ['pool', 'outcome'] as const;

function getOrCreate<T extends Counter | Gauge | Histogram>(
  name: string,
  factory: () => T,
): T {
  const existing = register.getSingleMetric(name);
  return (existing as T | undefined) ?? factory();
}

export const dbPoolWaitDuration = getOrCreate(
  DB_POOL_WAIT_DURATION_METRIC,
  () =>
    new Histogram({
      name: DB_POOL_WAIT_DURATION_METRIC,
      help: 'Time spent waiting to acquire a database connection from the pool',
      labelNames: POOL_LABELS,
      buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    }),
);

export const dbPoolUtilization = getOrCreate(
  DB_POOL_UTILIZATION_METRIC,
  () =>
    new Gauge({
      name: DB_POOL_UTILIZATION_METRIC,
      help: 'Ratio of in-use database connections to the pool maximum',
      labelNames: POOL_LABELS,
    }),
);

export const dbPoolAcquireTotal = getOrCreate(
  DB_POOL_ACQUIRE_TOTAL_METRIC,
  () =>
    new Counter({
      name: DB_POOL_ACQUIRE_TOTAL_METRIC,
      help: 'Total database connection acquisition attempts by outcome',
      labelNames: ACQUIRE_LABELS,
    }),
);

export type DbPoolName = 'primary' | 'replica';

/**
 * Records a connection acquisition wait and updates pool utilization.
 * `waitMs` is the time spent waiting for a connection, excluding SQL
 * execution time. `inUse`/`max` are used to compute utilization.
 */
export function recordPoolAcquisition(
  pool: DbPoolName,
  waitMs: number,
  inUse: number,
  max: number,
  outcome: 'success' | 'timeout' | 'error' = 'success',
): void {
  dbPoolWaitDuration.observe({ pool }, Math.max(0, waitMs) / 1000);
  dbPoolAcquireTotal.inc({ pool, outcome });
  if (max > 0) {
    dbPoolUtilization.set({ pool }, Math.min(1, Math.max(0, inUse / max)));
  }
}

/**
 * Clears all pool metric series. Intended for tests and shutdown cleanup.
 */
export function resetPoolMetrics(): void {
  dbPoolWaitDuration.reset();
  dbPoolUtilization.reset();
  dbPoolAcquireTotal.reset();
}

/**
 * Database Connection Pool Configuration
 *
 * Optimized for 10k+ user base with:
 * - Minimum 10 connections to handle baseline load
 * - Maximum 30 connections to prevent resource exhaustion
 * - Connection timeout handling
 * - Idle connection management
 */
export const connectionPoolConfig = registerAs(
  'connectionPool',
  (): PoolOptions => ({
    // Connection pool limits
    min: parseInt(process.env.DATABASE_POOL_MIN || '10', 10),
    max: parseInt(process.env.DATABASE_POOL_MAX || '30', 10),

    // Connection acquisition timeout (ms)
    idleTimeoutMillis: parseInt(
      process.env.DATABASE_POOL_IDLE_TIMEOUT || '30000',
      10,
    ),

    // Maximum connection lifetime (ms) - 1 hour
    connectionTimeoutMillis: parseInt(
      process.env.DATABASE_POOL_CONNECTION_TIMEOUT || '2000',
      10,
    ),

    // Maximum number of rows to return in a query result
    // Helps prevent OOM from large result sets
    max_rows: parseInt(process.env.DATABASE_POOL_MAX_ROWS || '10000', 10),

    // Enable PTIME (statement execution time) logging
    // Log queries that take longer than 100ms
    statement_timeout: parseInt(
      process.env.DATABASE_STATEMENT_TIMEOUT || process.env.DATABASE_WRITE_TIMEOUT_MS || '10000',
      10,
    ), // 100 seconds max

    // Enable query cancellation on socket timeout
    query_timeout: parseInt(process.env.DATABASE_QUERY_TIMEOUT || '10000', 10), // 10 seconds
  }),
);

/**
 * Read Replica Connection Pool Configuration
 */
export const connectionPoolReplicaConfig = registerAs(
  'connectionPoolReplica',
  (): PoolOptions => ({
    min: parseInt(process.env.DATABASE_REPLICA_POOL_MIN || '5', 10),
    max: parseInt(process.env.DATABASE_REPLICA_POOL_MAX || '20', 10),
    idleTimeoutMillis: parseInt(
      process.env.DATABASE_REPLICA_POOL_IDLE_TIMEOUT || '30000',
      10,
    ),
    connectionTimeoutMillis: parseInt(
      process.env.DATABASE_REPLICA_POOL_CONNECTION_TIMEOUT || '2000',
      10,
    ),
  }),
);

/**
 * Query Performance Thresholds
 */
export const queryPerformanceConfig = registerAs('queryPerformance', () => ({
  // Slow query threshold in milliseconds
  slowQueryThreshold: parseInt(
    process.env.SLOW_QUERY_THRESHOLD_MS || '100',
    10,
  ),

  // Enable query logging
  enableQueryLogging: process.env.ENABLE_QUERY_LOGGING === 'true',

  // Log EXPLAIN ANALYZE for queries exceeding threshold
  logExplainAnalyze: process.env.LOG_EXPLAIN_ANALYZE === 'true',

  // Maximum queries to keep in recent logs
  maxLoggedQueries: parseInt(process.env.MAX_LOGGED_QUERIES || '1000', 10),

  // Cache configuration
  cache: {
    // Enable query result caching
    enabled: process.env.QUERY_CACHE_ENABLED !== 'false',

    // Default TTL for cached query results (seconds)
    defaultTtl: parseInt(process.env.QUERY_CACHE_TTL || '60', 10),

    // Maximum cached entries
    maxEntries: parseInt(process.env.QUERY_CACHE_MAX_ENTRIES || '1000', 10),
  },
}));

/**
 * Index Management Configuration
 */
export const indexManagementConfig = registerAs('indexManagement', () => ({
  // Auto-analyze tables for query optimization
  autoAnalyze: process.env.AUTO_ANALYZE !== 'false',

  // Auto-vacuum configuration
  autoVacuum: process.env.AUTO_VACUUM !== 'false',

  // Analyze threshold - percentage of rows changed before auto-analyze
  analyzeThreshold: parseInt(process.env.ANALYZE_THRESHOLD || '10', 10),

  // Vacuum threshold - percentage of rows deleted before auto-vacuum
  vacuumThreshold: parseInt(process.env.VACUUM_THRESHOLD || '20', 10),

  // Index creation recommendations
  recommendIndexes: process.env.RECOMMEND_INDEXES !== 'false',
}));

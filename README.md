# StellarSwipe Backend

A robust NestJS backend for StellarSwipe, integrating Stellar's blockchain infrastructure with Soroban smart contract support.

## Project Structure

```
src/
├── config/              # Configuration modules
│   ├── stellar.config.ts     # Stellar blockchain configuration
│   ├── stellar.service.ts    # Stellar configuration service
│   ├── database.config.ts    # Database and Redis configuration
│   └── app.config.ts         # Application configuration
├── common/              # Shared utilities
│   ├── constants/       # Application constants
│   ├── decorators/      # Custom decorators (IsPublic, RateLimit)
│   ├── filters/         # Global exception filter
│   └── interceptors/    # Logging and transform interceptors
├── main.ts              # Application bootstrap
└── app.module.ts        # Root module
```

## Prerequisites

- Node.js 18+
- npm 9+
- Docker & Docker Compose (optional, for containerized development)
- PostgreSQL (or use Docker)
- Redis (or use Docker)

## Installation

1. Clone the repository:

```bash
git clone <repository-url>
cd stellarswipe-backend
```

2. Install dependencies:

```bash
npm install
```

3. Configure environment variables:

```bash
cp .env.example .env
# Edit .env with your configuration
```

## Environment Configuration

Key environment variables:

### Application

- `NODE_ENV`: development | production
- `PORT`: Server port (default: 3000)
- `HOST`: Server host (default: 0.0.0.0)
- `LOG_LEVEL`: debug | info | warn | error

### Database (PostgreSQL)

- `DATABASE_HOST`: Database host
- `DATABASE_PORT`: Database port (default: 5432)
- `DATABASE_USER`: Database user
- `DATABASE_PASSWORD`: Database password
- `DATABASE_NAME`: Database name

### Cache (Redis)

- `REDIS_HOST`: Redis host
- `REDIS_PORT`: Redis port (default: 6379)
- `REDIS_PASSWORD`: Redis password (optional)

### Stellar Blockchain

- `STELLAR_NETWORK`: testnet | mainnet (default: testnet)
- `STELLAR_HORIZON_URL`: Horizon API URL
- `STELLAR_SOROBAN_RPC_URL`: Soroban RPC endpoint
- `STELLAR_NETWORK_PASSPHRASE`: Network passphrase for signing
- `STELLAR_API_TIMEOUT`: API timeout in ms (default: 30000)
- `STELLAR_MAX_RETRIES`: Max API retries (default: 3)

### CORS

- `CORS_ORIGIN`: Comma-separated allowed origins
- `CORS_CREDENTIALS`: Enable credentials (default: true)

## Development

### Without Docker

Start development server:

```bash
npm run start:dev
```

The API will be available at `http://localhost:3000/api/v1`

### With Docker

Start all services:

```bash
docker-compose up -d
```

This starts:

- **PostgreSQL**: Port 5432
- **Redis**: Port 6379
- **NestJS App**: Port 3000

View logs:

```bash
docker-compose logs -f app
```

Stop services:

```bash
docker-compose down
```

## Available Commands

```bash
# Development
npm run start:dev          # Watch mode
npm run start:debug        # Debug mode
npm start                  # Production mode

# Build
npm run build              # Compile TypeScript

# Code Quality
npm run lint               # Run ESLint
npm run lint:fix           # Fix linting issues
npm run format             # Format code with Prettier

# Testing
npm test                   # Run tests
npm run test:watch         # Watch mode
npm run test:cov           # Coverage report
npm run test:debug         # Debug tests
```

## Stellar Integration

### Horizon API (Testnet)

```
https://horizon-testnet.stellar.org
```

### Soroban RPC (Testnet)

```
https://soroban-testnet.stellar.org:443
```

### Network Configuration

**Testnet** (default):

- Network Passphrase: `Test SDF Network ; September 2015`
- Horizon: `https://horizon-testnet.stellar.org`
- Soroban RPC: `https://soroban-testnet.stellar.org:443`

**Mainnet** (when ready):

- Network Passphrase: `Public Global Stellar Network ; September 2015`
- Horizon: `https://horizon.stellar.org`
- Soroban RPC: `https://soroban-mainnet.stellar.org:443`

## API Structure

### Global Configuration

- **Global Prefix**: `/api/v1`
- **Exception Filter**: Catches all errors and formats responses
- **Interceptors**: Logging and response transformation
- **Validation**: Automatic DTO validation

### Common Response Format

Success response:

```json
{
  "success": true,
  "data": {
    /* response data */
  },
  "timestamp": "2026-01-19T12:00:00.000Z"
}
```

Error response:

```json
{
  "statusCode": 400,
  "message": "Error message",
  "timestamp": "2026-01-19T12:00:00.000Z",
  "path": "/api/v1/endpoint"
}
```

## Code Quality

### ESLint Configuration

- TypeScript strict mode enabled
- No unused variables allowed
- Prettier integration for automatic formatting

### Prettier Formatting

- Semi-colons enabled
- Single quotes
- 80 character line width
- 2-space indentation

Check formatting:

```bash
npm run lint
npm run format
```

## Database

### TypeORM Integration

- Configured with PostgreSQL
- Migrations support
- Automatic synchronization in development
- SSL support for production

### Migrations

Create migration:

```bash
npm run typeorm migration:create src/migrations/CreateUsersTable
```

Run migrations:

```bash
npm run typeorm migration:run
```

## Testing

### Jest Configuration

- TypeScript support via `ts-jest`
- Coverage reporting

Run tests:

```bash
npm test
npm run test:watch
npm run test:cov
```

## Production Deployment

### Build

```bash
npm run build
```

### Docker Image

```bash
docker build -t stellarswipe-backend:latest .
docker run -p 3000:3000 --env-file .env stellarswipe-backend:latest
```

### Environment Setup

1. Set `NODE_ENV=production`
2. Configure all required environment variables
3. Use strong database password
4. Set Redis password
5. Configure CORS appropriately

## Troubleshooting

### Connection Issues

- Ensure PostgreSQL is running on configured host/port
- Ensure Redis is running and accessible
- Check network connectivity to Stellar endpoints

### Module Not Found

```bash
npm install
npm run build
```

### Port Already in Use

```bash
# Change PORT in .env or kill existing process
lsof -i :3000
kill -9 <PID>
```

## Queue Operational Runbook

### Architecture

Async tasks are processed via **BullMQ/Bull** backed by Redis. Three priority tiers exist:

| Queue | Priority | Use case |
|---|---|---|
| `critical-queue` | 1 (highest) | Market order execution, stop-loss triggers |
| `priority-queue` | 10–100 | Limit orders, notifications, webhooks |
| `low-priority-queue` | 1000 (lowest) | Analytics, leaderboard updates |
| `dead-letter` | — | Failed jobs after all retries exhausted |
| `notifications` | 100 (NORMAL) | Async notification delivery |

### Worker Concurrency by Category

`PriorityQueueWorker` consumes the priority tiers with a separate concurrency ceiling per workload category, so saturating one category never takes worker slots from the other:

| Category | Queues | Env var | Default |
|---|---|---|---|
| Latency-sensitive | `critical-queue`, `priority-queue` | `QUEUE_CONCURRENCY_LATENCY_SENSITIVE` | 10 |
| Background | `low-priority-queue` | `QUEUE_CONCURRENCY_BACKGROUND` | 2 |

Each ceiling is the maximum number of jobs of that category running at once per instance (shared across the category's queues). Both values must be integers between 1 and 1000 and are validated at startup. Feature modules register a handler per job type with `PriorityQueueWorker.registerHandler(type, handler)`; jobs without a handler fail permanently and go to the DLQ.

### Retry Policy

All queued jobs use exponential backoff with 3 attempts by default:
```
attempts: 3, backoff: { type: 'exponential', delay: 2000ms }
```
Fatal errors (unauthorized, not found, validation failed) skip retries and go directly to the DLQ.

### Dead-Letter Queue (DLQ)

Jobs that exhaust all retries land in the `dead-letter` queue. Operators can:

```bash
# List dead-lettered jobs
GET /api/v1/admin/dead-letter

# Retry a specific DLQ entry
POST /api/v1/admin/dead-letter/:id/retry

# Discard a DLQ entry permanently
DELETE /api/v1/admin/dead-letter/:id
```

### Payload Versioning

Jobs can outlive a deployment, so priority-queue payloads carry a `schemaVersion` (see `PRIORITY_JOB_SCHEMA` in `src/queue/priority-queue.service.ts`). Processors read job data through `PriorityQueueService.readJobData(job)`, which migrates older payloads one version at a time to the current schema before the handler sees them. Payloads enqueued before versioning have no `schemaVersion` and are treated as version 1.

Changing the payload shape:

1. Bump the schema's current version and add a migration from the previous version (`migrations[n]` upgrades version `n` to `n + 1`).
2. Keep existing migrations so jobs from every earlier supported version still upgrade.

**Unknown versions** (newer than the running build, malformed, or with no migration path) fail with `UnsupportedPayloadVersionError`. `readJobData` discards the job from further retries, so it fails after a single attempt with that error as its failure reason. Because the error is a `PermanentError`, `JobErrorHandler` treats it as fatal and moves the job to the DLQ with an alert. The starvation sweep leaves such jobs in place instead of promoting them. After deploying a build that supports the version, retry the job from the DLQ.

### Job Scheduler Dashboard

```bash
# View all registered cron jobs and last execution status
GET /api/v1/jobs/status

# View execution history for a job
GET /api/v1/jobs/:name/history

# Trigger a job immediately
POST /api/v1/jobs/:name/trigger

# Pause / resume a job
POST /api/v1/jobs/:name/pause
POST /api/v1/jobs/:name/resume
```

Every replica registers the same cron jobs, so each run takes a Redis lease (`stellarswipe:lock:scheduled-job:<name>`) first. Only the replica holding the lease executes the job; the others skip that tick. The lease is renewed while the job runs and released when it finishes. If a replica crashes mid-run, the lease expires after `lockTtlMs` (default 5 minutes, set per job in `JobDefinition`) and the next tick runs normally. If Redis is unreachable, the run is skipped rather than executed on every replica.

### Health Check

Queue connectivity is included in the readiness probe:

```bash
GET /api/v1/health/queue   # queue-only check
GET /api/v1/health/ready   # full readiness (DB + Redis + queue + blockchain)
```

A `503` on `/health/queue` means Redis is unreachable (Bull uses Redis). Restore Redis connectivity — Bull reconnects automatically.

### Cron Expression Overrides

All cron schedules can be overridden via environment variables without code changes. See `JobSchedulerService.register()` for the `cronEnvKey` per job.

### Stuck Job Detection

`StuckJobDetectorService` runs every 5 minutes and quarantines active jobs that exceed their registered `maxDurationMs`. Quarantined jobs are moved to failed state and logged with `type: job_quarantined`.

---


1. Create feature branch: `git checkout -b feature/new-feature`
2. Commit changes using the [Conventional Commits](https://www.conventionalcommits.org/) format, e.g. `git commit -m 'feat(trades): add new feature'`
3. Push to branch: `git push origin feature/new-feature`
4. Submit Pull Request

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full commit message format,
allowed types, and examples.

### Git hooks (commitlint + Husky)

[Husky](https://typicode.github.io/husky/) git hooks are installed automatically
when you run `npm install` (via the `prepare` script):

- **`commit-msg`** — runs [commitlint](https://commitlint.js.org/) to reject any
  commit message that doesn't follow the Conventional Commits format.
- **`pre-push`** — runs `npm run lint` and `npm run test:smoke` before a push is
  allowed.

You can bypass hooks in an emergency with `git commit --no-verify` /
`git push --no-verify`.

## Releases & Changelog

This project follows [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`, `perf:`, `test:`, `build:`, `ci:`, etc.) for commit messages. `CHANGELOG.md` is generated automatically from this commit history using [`conventional-changelog-cli`](https://github.com/conventional-changelog/conventional-changelog).

### Automated releases (semantic-release)

The `.github/workflows/release.yml` workflow runs **semantic-release** automatically on every push to `main`. It:

1. Analyzes commit messages since the last tag to determine the next semantic version (`patch` / `minor` / `major`).
2. Bumps `package.json` version and prepends an entry to `CHANGELOG.md`.
3. Creates a git tag (e.g. `v1.2.0`) and a GitHub Release with generated notes.
4. Commits the updated `package.json` and `CHANGELOG.md` back to `main`.

Required repository secret: `GITHUB_TOKEN` (provided automatically by GitHub Actions).

#### Dry-run mode

To verify what semantic-release would do **without publishing** anything:

```bash
npx semantic-release --dry-run
```

Set `CI=true` in your shell if running outside of a CI environment. The dry-run prints the computed next version and release notes without creating tags, commits, or a GitHub Release.

### Generating the changelog manually

When cutting a release manually:

1. Make sure commit messages since the last release follow the Conventional Commits format. Use a `BREAKING CHANGE:` footer (or a `!` after the type/scope, e.g. `feat!:`) for any breaking change — these are surfaced in their own dedicated section of the changelog.
2. Run:

   ```bash
   npm run changelog
   ```

   This parses commits since the last git tag (or the full history if no tag exists yet) and prepends a categorized entry (Features, Bug Fixes, Breaking Changes, etc.) to the top of `CHANGELOG.md`. If `CHANGELOG.md` does not exist, it will be created.
3. Review the generated entry, then commit it together with the version bump:

   ```bash
   git add CHANGELOG.md
   git commit -m "chore(release): update changelog"
   ```
4. Tag the release (e.g. `git tag v1.2.0`) so the next changelog run only picks up commits made after this point.

To regenerate the changelog for the entire commit history from scratch (e.g. to fix formatting), use:

```bash
npm run changelog:init
```

This rewrites `CHANGELOG.md` from the very first commit instead of appending only the new entries.

## Dependency Vulnerability Scanning

The `.github/workflows/audit.yml` workflow runs `npm audit --audit-level=high` on every PR and push to `main`, and on a daily schedule. The build **fails** when any high or critical severity vulnerability is introduced.

### Handling findings

- **Fix it** — upgrade the affected package or its parent dependency.
- **Accept the risk** — if no fix is available (e.g. a transitive dependency you don't control), add the advisory ID to `.auditignore` with a mandatory comment explaining the reason and a review-by date. See `.auditignore` for the required format.

Do **not** use `--force` or blanket-ignore the entire scan. Every suppression must be justified individually.

## Module Dependency Graph

Regenerate the NestJS module dependency graph at any time:

```bash
npm run docs:module-graph
```

This scans all `*.module.ts` files under `src/`, extracts `@Module` `imports` arrays, and writes a Mermaid diagram to `docs/module-graph.md`.

The script exits with code `1` and prints the offending cycles if circular module dependencies are detected. Circular nodes are highlighted in red in the generated diagram.

### What to do when circular dependencies are found

1. Look at the printed cycle (e.g. `A → B → C → A`).
2. Extract the shared logic into a new `CommonModule` that both modules can import without creating a cycle.
3. Re-run `npm run docs:module-graph` to confirm the cycle is gone.

## Docker Compose

`docker-compose.yml` runs the app, PostgreSQL and Redis for local development. Every variable has a development default; put overrides in a `.env` file.

```bash
# Full stack
docker-compose up -d

# Single services
docker-compose up -d postgres
docker-compose up -d redis
```

## Development Data

`npm run seed` fills the database with 60 fake users and their preferences, interests, swipes, matches and messages. It can be run repeatedly, and skips the fake data when `NODE_ENV` is `production` or `mainnet`. See [src/database/seeds/README.md](src/database/seeds/README.md).

## E2E Tests

`npm run test:e2e` covers registration, login, profile update, swipe, match and chat. It **drops and recreates** the schema of the PostgreSQL database named by `TEST_DATABASE_NAME` (default `stellarswipe_test`), and refuses to run unless that name contains `test`. The connection is set with `TEST_DATABASE_HOST`, `_PORT`, `_USER` and `_PASSWORD`.

## Documentation

### Dependencies

- **@nestjs/common**: NestJS core functionality
- **@nestjs/config**: Environment configuration management
- **@stellar/stellar-sdk**: Stellar blockchain SDK
- **@soroban-js/stellar-sdk**: Soroban smart contract SDK
- **typeorm**: ORM for database operations
- **ioredis**: Redis client
- **class-validator**: DTO validation

### Dev Dependencies

- **typescript**: 5.3.3
- **@nestjs/cli**: NestJS CLI tools
- **eslint**: Code linting
- **prettier**: Code formatting
- **jest**: Testing framework

## License

MIT

## Handsoff notes

<!-- handsoff-issue-1092 -->
- #1092: Implement structured request ID correlation logging

<!-- handsoff-issue-1069 -->
- #1069: NestJS: Centralize authorization policies in guards

<!-- handsoff-issue-1147 -->
- #1147: Define transaction boundaries for multi-step service commands

<!-- handsoff-issue-1149 -->
- #1149: Introduce DataLoader batching for GraphQL resolvers

<!-- handsoff-issue-1160 -->
- #1160: Enforce resource authorization with reusable NestJS guards

<!-- handsoff-issue-1162 -->
- #1162: Add dead-letter handling for failed background jobs

<!-- handsoff-issue-1167 -->
- #1167: Add optimistic concurrency control for mutable resources

<!-- handsoff-issue-1237 -->
- #1237: Add Redis failover behavior tests for cache-backed services

<!-- handsoff-issue-1238 -->
- #1238: Add correlation context to scheduled and queued task logs

<!-- handsoff-issue-1303 -->
- #1303: Add request locale negotiation guardrails

<!-- handsoff-issue-1304 -->
- #1304: Add GraphQL query complexity limits by authenticated role

<!-- handsoff-issue-1305 -->
- #1305: Add GraphQL request depth limit configuration

<!-- handsoff-issue-1306 -->
- #1306: Add HTTP request timeout handling for long-running endpoints

<!-- handsoff-issue-1281 -->
- #1281: Prevent duplicate withdrawal submissions under concurrency

<!-- handsoff-issue-1282 -->
- #1282: Add withdrawal destination allowlist management

<!-- handsoff-issue-1283 -->
- #1283: Add transaction memo policy validation by operation type

<!-- handsoff-issue-1284 -->
- #1284: Handle Stellar transaction fee changes before submission

<!-- handsoff-issue-1285 -->
- #1285: Add configurable maximum age for Stellar transaction envelopes

<!-- handsoff-issue-1286 -->
- #1286: Validate Soroban authorization expiration before submission

<!-- handsoff-issue-1287 -->
- #1287: Add Stellar asset registry change audit events

<!-- handsoff-issue-1288 -->
- #1288: Add asset registry cache invalidation on updates

<!-- handsoff-issue-1200 -->
- #1200: Add contract tests for generated OpenAPI and SDK types

<!-- handsoff-issue-1204 -->
- #1204: Add wallet ownership verification before signing requests

<!-- handsoff-issue-1205 -->
- #1205: Implement wallet unlinking with active-position safeguards

<!-- handsoff-issue-1206 -->
- #1206: Validate Stellar network selection across transaction endpoints

<!-- handsoff-issue-1207 -->
- #1207: Add Soroban simulation result caching with ledger-aware invalidation

<!-- handsoff-issue-1208 -->
- #1208: Persist Horizon cursor checkpoints for resumable ingestion

<!-- handsoff-issue-1214 -->
- #1214: Redact sensitive fields from audit event payloads

<!-- handsoff-issue-1216 -->
- #1216: Enforce tenant context propagation in asynchronous jobs

<!-- handsoff-issue-992 -->
- #992: Implement a scheduled expiry job for stale, un-swiped Trade Signals

<!-- handsoff-issue-1194 -->
- #1194: Integrate slippage calculations with live market data

<!-- handsoff-issue-1198 -->
- #1198: Add retry and dead-letter handling to search indexing

<!-- handsoff-issue-1199 -->
- #1199: Add idempotency keys to payout endpoints

<!-- handsoff-issue-1217 -->
- #1217: Add request-level authorization tests for admin mutations

<!-- handsoff-issue-1218 -->
- #1218: Prevent mass assignment in user profile updates

<!-- handsoff-issue-1271 -->
- #1271: Implement provider onboarding state machine

<!-- handsoff-issue-1272 -->
- #1272: Add provider compliance document expiry tracking

<!-- handsoff-issue-1273 -->
- #1273: Require verified email before API key creation

<!-- handsoff-issue-1274 -->
- #1274: Add API key rotation with overlap window

<!-- handsoff-issue-1275 -->
- #1275: Enforce API key expiration during authentication

<!-- handsoff-issue-1276 -->
- #1276: Add API key last-used tracking without excessive writes

<!-- handsoff-issue-1297 -->
- #1297: Add batch limits and validation to portfolio imports

<!-- handsoff-issue-1298 -->
- #1298: Implement asynchronous portfolio import processing

<!-- handsoff-issue-1289 -->
- #1289: Support provider profile change notifications

<!-- handsoff-issue-1290 -->
- #1290: Add provider suspension workflow and access enforcement

<!-- handsoff-issue-1291 -->
- #1291: Add signal publication limits per provider

<!-- handsoff-issue-1292 -->
- #1292: Add signal expiration policy validation

<!-- handsoff-issue-1345 -->
- #1345: Serialize Stellar account sequence allocation

<!-- handsoff-issue-1346 -->
- #1346: Validate multisignature signer weights before transaction assembly

<!-- handsoff-issue-1347 -->
- #1347: Normalize and validate signed transaction XDR input

<!-- handsoff-issue-1348 -->
- #1348: Persist ledger sequence with transaction confirmation records

<!-- handsoff-issue-1329 -->
- #1329: Implement MFA recovery code rotation

<!-- handsoff-issue-1330 -->
- #1330: Add trusted device enrollment and revocation

<!-- handsoff-issue-1331 -->
- #1331: Add endpoint to list and revoke active sessions

<!-- handsoff-issue-1332 -->
- #1332: Prevent unsafe OAuth account linking conflicts

<!-- handsoff-issue-1333 -->
- #1333: Add configurable login anomaly risk signals

<!-- handsoff-issue-1334 -->
- #1334: Enforce API key scopes on WebSocket connections

<!-- handsoff-issue-1335 -->
- #1335: Add API key quota counters by scope

<!-- handsoff-issue-1336 -->
- #1336: Implement account suspension and reactivation workflow

<!-- handsoff-issue-1337 -->
- #1337: Add user consent withdrawal handling

<!-- handsoff-issue-1338 -->
- #1338: Implement user data retention policy evaluation service

<!-- handsoff-issue-1339 -->
- #1339: Handle out-of-order payment webhook events

<!-- handsoff-issue-1340 -->
- #1340: Reconcile unmatched incoming payment records

<!-- handsoff-issue-1341 -->
- #1341: Deduplicate Stellar deposits using transaction and operation identity

<!-- handsoff-issue-1342 -->
- #1342: Add configurable deposit confirmation policy by asset

<!-- handsoff-issue-1343 -->
- #1343: Prevent trustline removal while dependent balances exist

<!-- handsoff-issue-1344 -->
- #1344: Enforce sponsored transaction budget limits

<!-- handsoff-issue-1349 -->
- #1349: Reconcile provider follower counts with relationship records

<!-- handsoff-issue-1350 -->
- #1350: Enforce per-user copy trading exposure limits

<!-- handsoff-issue-1351 -->
- #1351: Handle partial fills in copy trading allocations

<!-- handsoff-issue-1352 -->
- #1352: Add pause and resume controls for copy trading relationships

<!-- handsoff-issue-1353 -->
- #1353: Add portfolio rebalance preview endpoint

<!-- handsoff-issue-1354 -->
- #1354: Add holdings cost basis correction workflow

<!-- handsoff-issue-1355 -->
- #1355: Separate realized and unrealized portfolio profit calculations

<!-- handsoff-issue-1356 -->
- #1356: Detect missing portfolio valuation snapshots

<!-- handsoff-issue-1357 -->
- #1357: Suppress email notifications after permanent bounce

<!-- handsoff-issue-1358 -->
- #1358: Enforce SMS opt-out across notification workflows

<!-- handsoff-issue-1359 -->
- #1359: Apply WebSocket backpressure for slow notification clients

<!-- handsoff-issue-1360 -->
- #1360: Add notification inbox unread count endpoint

<!-- handsoff-issue-1418 -->
- #1418: Keep uploaded files unavailable until required security scanning passes

<!-- handsoff-issue-1419 -->
- #1419: Isolate temporary upload paths by tenant and upload operation

<!-- handsoff-issue-1420 -->
- #1420: Verify uploaded content hashes before making files durable

<!-- handsoff-issue-1421 -->
- #1421: Neutralize spreadsheet formulas in generated CSV exports

<!-- handsoff-issue-1410 -->
- #1410: Support versioned envelope encryption for stored provider credentials

<!-- handsoff-issue-1456 -->
- #1456: Persist AI assistant conversation threads with ownership checks

<!-- handsoff-issue-1468 -->
- #1468: Add support ticket resolution codes and reopen rules

<!-- handsoff-issue-1478 -->
- #1478: Rebuild achievement progress from an event checkpoint

<!-- handsoff-issue-1486 -->
- #1486: Add bulk archive for activity-feed entries

<!-- handsoff-issue-1490 -->
- #1490: Add business calendars to SLA deadline calculation

<!-- handsoff-issue-1491 -->
- #1491: Track SLA pause reasons and elapsed-time segments

<!-- handsoff-issue-1492 -->
- #1492: Add an SLA policy simulation endpoint

<!-- handsoff-issue-1493 -->
- #1493: Expose SLA compliance aggregates by service and period

<!-- handsoff-issue-1494 -->
- #1494: Make SLA breach alerts idempotent across worker retries

<!-- handsoff-issue-1495 -->
- #1495: Reconcile SEP-24 transaction status with the anchor

<!-- handsoff-issue-1496 -->
- #1496: Enforce expiry and resume rules for SEP-24 interactive flows

<!-- handsoff-issue-1497 -->
- #1497: Normalize anchor error codes in SEP-24 API responses

<!-- handsoff-issue-1498 -->
- #1498: Expose SEP-24 quote and fee components

<!-- handsoff-issue-1499 -->
- #1499: Negotiate anchor capabilities for SEP-24 flows

<!-- handsoff-issue-1500 -->
- #1500: Validate SEP-24 requests against anchor-required fields

<!-- handsoff-issue-1409 -->
- #1409: Fail fast when production encryption secrets are weak or placeholders

<!-- handsoff-issue-1411 -->
- #1411: Validate JWT issuer and audience per authentication strategy

<!-- handsoff-issue-1412 -->
- #1412: Refresh cached signing keys safely when a JWT key ID is unknown

<!-- handsoff-issue-1413 -->
- #1413: Revoke active refresh sessions after a successful password reset

<!-- handsoff-issue-1422 -->
- #1422: Publish completed export artifacts atomically

<!-- handsoff-issue-1425 -->
- #1425: Define catch-up behavior for scheduled jobs missed during downtime

<!-- handsoff-issue-1426 -->
- #1426: Preserve configured time zones in recurring schedule evaluation

<!-- handsoff-issue-1427 -->
- #1427: Detect stalled background workers with independent liveness heartbeats

<!-- handsoff-issue-1505 -->
- #1505: Validate Stellar issuer authorization before allowing trade execution

<!-- handsoff-issue-1506 -->
- #1506: Include operation fee and reserve deltas in Stellar transaction previews

<!-- handsoff-issue-1512 -->
- #1512: Include Stellar network degradation context in trade quotes

<!-- handsoff-issue-1513 -->
- #1513: Record user consent for provider strategy mirroring

<!-- handsoff-issue-1401 -->
- #1401: Disable implicit DTO coercion for security-sensitive numeric fields

<!-- handsoff-issue-1402 -->
- #1402: Normalize Unicode identifiers before uniqueness checks

<!-- handsoff-issue-1403 -->
- #1403: Standardize omitted and null semantics for PATCH requests

<!-- handsoff-issue-1404 -->
- #1404: Bound query parameter counts and repeated-value lengths

<!-- handsoff-issue-1405 -->
- #1405: Require explicit offsets for API timestamp filters

<!-- handsoff-issue-1406 -->
- #1406: Restrict API documentation endpoints by deployment policy

<!-- handsoff-issue-1407 -->
- #1407: Apply no-store cache policy to personalized API responses

<!-- handsoff-issue-1408 -->
- #1408: Add regression tests for secret and PII redaction in structured logs

<!-- handsoff-issue-1414 -->
- #1414: Consume OAuth state values atomically and only once

<!-- handsoff-issue-1415 -->
- #1415: Prevent account enumeration in credential recovery responses

<!-- handsoff-issue-1416 -->
- #1416: Rate-limit credential recovery by account and network source

<!-- handsoff-issue-1612 -->
- #1612: Add finality-aware settlement status for submitted transactions

<!-- handsoff-issue-1616 -->
- #1616: Add per-subscription webhook delivery replay controls

<!-- handsoff-issue-1618 -->
- #1618: Return quote-source fallback details in trade quote responses

<!-- handsoff-issue-1621 -->
- #1621: Record signal execution eligibility at decision time

<!-- handsoff-issue-1624 -->
- #1624: Deduplicate queued work by domain event identity

<!-- handsoff-issue-1625 -->
- #1625: Apply backpressure when asynchronous processing queues grow

<!-- handsoff-issue-1626 -->
- #1626: Expose task progress for long-running backend operations

<!-- handsoff-issue-1627 -->
- #1627: Map Horizon and Soroban failures to stable domain error codes

<!-- handsoff-issue-1628 -->
- #1628: Scope account event pagination to wallet and network

<!-- handsoff-issue-1629 -->
- #1629: Write signal ingestion results through a transactional outbox

<!-- handsoff-issue-1630 -->
- #1630: Precompute leaderboard aggregates without blocking API requests

<!-- handsoff-issue-1631 -->
- #1631: Use fixed-precision decimal arithmetic for trade calculations

<!-- handsoff-issue-1634 -->
- #1634: Checkpoint Soroban contract event indexing by ledger range

<!-- handsoff-issue-1636 -->
- #1636: Authorize WebSocket subscriptions against wallet ownership

<!-- handsoff-issue-1637 -->
- #1637: Audit backend trade state transitions with correlation identifiers

<!-- handsoff-issue-1638 -->
- #1638: Persist Soroban simulation resource estimates on trade intents

import { registerAs } from '@nestjs/config';

/**
 * #944 — Configurable retry policy for the shared priority/critical/low-priority
 * Bull queues (see `PriorityQueueService.addJob`).
 *
 * Lets operators tune the default number of attempts and the exponential
 * backoff delay via environment variables, without a code change/redeploy.
 * Defaults match the values that were previously hardcoded in
 * `PriorityQueueService.addJob()` (attempts: 3, backoff: exponential/2000ms).
 *
 * Per-call `options` passed to `addJob()` still take precedence over these
 * defaults.
 *
 * #1428 — Retry policies are validated centrally (attempts, backoff type and
 * delay, and the worst-case total retry duration) both when a policy is
 * registered and when configuration loads, and a hard maximum retry horizon
 * is enforced for every supported job category.
 */

export type QueueBackoffType = 'fixed' | 'exponential';

export interface QueueRetryConfig {
  attempts: number;
  backoffType: QueueBackoffType;
  backoffDelay: number;
}

/** Supported job categories that share the queue retry policy. */
export const QUEUE_JOB_CATEGORIES = [
  'critical',
  'priority',
  'low-priority',
] as const;

export type QueueJobCategory = (typeof QUEUE_JOB_CATEGORIES)[number];

/** Hard bounds applied to every retry policy. */
export const RETRY_POLICY_LIMITS = {
  minAttempts: 1,
  maxAttempts: 10,
  minBackoffDelayMs: 0,
  maxBackoffDelayMs: 60_000,
  /** Hard maximum retry horizon (ms) for all job categories. */
  maxRetryHorizonMs: 60 * 60 * 1000,
} as const;

export class InvalidRetryPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRetryPolicyError';
  }
}

/**
 * Worst-case total retry duration (ms) for a policy, i.e. the sum of all
 * backoff delays between attempts. `attempts` includes the first, non-retry
 * attempt, so there are `attempts - 1` delays.
 *
 * - fixed:       delay * (attempts - 1)
 * - exponential: delay * (2^(attempts - 1) - 1)
 */
export function computeWorstCaseRetryDurationMs(
  policy: Pick<QueueRetryConfig, 'attempts' | 'backoffType' | 'backoffDelay'>,
): number {
  const retries = Math.max(0, policy.attempts - 1);
  if (retries === 0) return 0;
  if (policy.backoffType === 'fixed') {
    return policy.backoffDelay * retries;
  }
  return policy.backoffDelay * (2 ** retries - 1);
}

/**
 * Validates a retry policy and returns it unchanged. Throws
 * `InvalidRetryPolicyError` when attempts, backoff type/delay or the
 * worst-case total retry duration fall outside the allowed bounds.
 */
export function validateRetryPolicy(
  policy: Partial<QueueRetryConfig>,
  context = 'queue retry policy',
): QueueRetryConfig {
  const { attempts, backoffType, backoffDelay } = policy;

  if (
    typeof attempts !== 'number' ||
    !Number.isInteger(attempts) ||
    attempts < RETRY_POLICY_LIMITS.minAttempts ||
    attempts > RETRY_POLICY_LIMITS.maxAttempts
  ) {
    throw new InvalidRetryPolicyError(
      `${context}: attempts must be an integer between ` +
        `${RETRY_POLICY_LIMITS.minAttempts} and ${RETRY_POLICY_LIMITS.maxAttempts}, got ${String(attempts)}`,
    );
  }

  if (backoffType !== 'fixed' && backoffType !== 'exponential') {
    throw new InvalidRetryPolicyError(
      `${context}: backoffType must be "fixed" or "exponential", got ${String(backoffType)}`,
    );
  }

  if (
    typeof backoffDelay !== 'number' ||
    !Number.isFinite(backoffDelay) ||
    backoffDelay < RETRY_POLICY_LIMITS.minBackoffDelayMs ||
    backoffDelay > RETRY_POLICY_LIMITS.maxBackoffDelayMs
  ) {
    throw new InvalidRetryPolicyError(
      `${context}: backoffDelay must be between ` +
        `${RETRY_POLICY_LIMITS.minBackoffDelayMs} and ${RETRY_POLICY_LIMITS.maxBackoffDelayMs}ms, got ${String(backoffDelay)}`,
    );
  }

  const horizon = computeWorstCaseRetryDurationMs({
    attempts,
    backoffType,
    backoffDelay,
  });
  if (horizon > RETRY_POLICY_LIMITS.maxRetryHorizonMs) {
    throw new InvalidRetryPolicyError(
      `${context}: worst-case retry duration ${horizon}ms exceeds the ` +
        `maximum retry horizon of ${RETRY_POLICY_LIMITS.maxRetryHorizonMs}ms`,
    );
  }

  return { attempts, backoffType, backoffDelay };
}

/**
 * Validates a retry policy for a specific job category, enforcing the same
 * hard maximum retry horizon for every supported category.
 */
export function validateJobCategoryRetryPolicy(
  category: QueueJobCategory,
  policy: Partial<QueueRetryConfig>,
): QueueRetryConfig {
  if (!QUEUE_JOB_CATEGORIES.includes(category)) {
    throw new InvalidRetryPolicyError(
      `Unsupported queue job category: ${String(category)}`,
    );
  }
  return validateRetryPolicy(policy, `queue retry policy (${category})`);
}

function parseIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) {
    throw new InvalidRetryPolicyError(
      `${name} must be an integer, got "${raw}"`,
    );
  }
  return parsed;
}

function parseBackoffTypeEnv(name: string, fallback: QueueBackoffType) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (raw !== 'fixed' && raw !== 'exponential') {
    throw new InvalidRetryPolicyError(
      `${name} must be "fixed" or "exponential", got "${raw}"`,
    );
  }
  return raw;
}

export const queueRetryConfig = registerAs('queueRetry', () =>
  validateRetryPolicy(
    {
      attempts: parseIntegerEnv('QUEUE_RETRY_ATTEMPTS', 3),
      backoffType: parseBackoffTypeEnv(
        'QUEUE_RETRY_BACKOFF_TYPE',
        'exponential',
      ),
      backoffDelay: parseIntegerEnv('QUEUE_RETRY_BACKOFF_DELAY_MS', 2000),
    },
    'queueRetry configuration',
  ),
);

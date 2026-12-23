import type { QueueOptions } from 'bull';

/**
 * Default options for background queues (#1737).
 *
 * Failed jobs are retried up to 3 attempts in total with exponential backoff
 * (2s, then 4s). Completed and failed jobs are capped so Redis does not grow
 * without bound.
 */
export const BACKGROUND_JOB_OPTIONS: NonNullable<
  QueueOptions['defaultJobOptions']
> = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: 1000,
  removeOnFail: 1000,
};

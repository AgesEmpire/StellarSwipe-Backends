import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ProviderPerformanceSnapshotService } from './provider-performance-snapshot.service';
import { SnapshotWindowType } from './snapshot-window';

/**
 * Generates provider performance snapshots for the most recently completed
 * UTC day, ISO week and month (#1620). Generation is idempotent per
 * provider/window, so re-runs and multiple replicas firing together are
 * harmless; a completed window that already exists is left untouched.
 */
@Injectable()
export class GenerateProviderPerformanceSnapshotsJob {
  private readonly logger = new Logger(GenerateProviderPerformanceSnapshotsJob.name);

  constructor(private readonly snapshots: ProviderPerformanceSnapshotService) {}

  @Cron('15 0 * * *', { name: 'provider-performance-window-snapshots', timeZone: 'UTC' })
  async run(now: Date = new Date()): Promise<void> {
    for (const windowType of Object.values(SnapshotWindowType)) {
      try {
        const { window, generated, failed } = await this.snapshots.generateCompletedWindows(
          windowType,
          now,
        );
        this.logger.log(
          `Provider ${windowType} snapshots for ${window.start.toISOString()}: ` +
            `${generated} generated, ${failed} failed`,
        );
      } catch (error) {
        this.logger.error(
          `Provider ${windowType} snapshot generation failed: ${(error as Error).message}`,
        );
      }
    }
  }
}

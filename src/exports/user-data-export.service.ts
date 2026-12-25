import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import {
  BulkExport,
  ExportFormat,
  ExportStatus,
  ExportType,
} from './entities/bulk-export.entity';

/** Shared with ExportsService — same Bull queue, same job name */
const EXPORT_QUEUE = 'bulk-exports';
const EXPORT_JOB = 'process-export';

/** Signed S3 URL TTL for completed GDPR exports: 24 hours in milliseconds */
export const USER_DATA_EXPORT_URL_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class UserDataExportService {
  private readonly logger = new Logger(UserDataExportService.name);

  constructor(
    @InjectRepository(BulkExport)
    private readonly exportRepo: Repository<BulkExport>,
    @InjectQueue(EXPORT_QUEUE)
    private readonly exportQueue: Queue,
  ) {}

  /**
   * Queue a GDPR user-data export for the given user.
   * Returns immediately with the queued export record (status: PENDING).
   * The processor compiles profile, swipes, matches, and messages into a
   * JSON file, stores it in S3 with a signed URL valid for 24 hours, and
   * emails the download link to the user's verified email address.
   */
  async queueUserDataExport(userId: string): Promise<BulkExport> {
    const exportRecord = this.exportRepo.create({
      userId,
      type: ExportType.USER_DATA,
      format: ExportFormat.JSON,
      status: ExportStatus.PENDING,
    });

    const saved = await this.exportRepo.save(exportRecord);

    await this.exportQueue.add(
      EXPORT_JOB,
      { exportId: saved.id },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );

    this.logger.log(
      `GDPR user-data export queued: exportId=${saved.id} userId=${userId}`,
    );

    return saved;
  }
}

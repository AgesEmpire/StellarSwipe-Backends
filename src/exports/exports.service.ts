import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BulkExport, ExportFormat, ExportStatus, ExportType } from './entities/bulk-export.entity';
import { InitiateExportDto } from './dto/initiate-export.dto';
import {
  TaxReportTotalValidatorService,
  TaxReportValidationError,
} from './tax-report-total-validator.service';

export const EXPORT_QUEUE = 'bulk-exports';
export const EXPORT_JOB = 'process-export';

/** Temporary download URL TTL: 1 hour */
const URL_TTL_MS = 60 * 60 * 1000;

/** Max concurrent pending/processing exports per user */
const MAX_ACTIVE_EXPORTS = 3;

/**
 * Private staging directory where in-progress artifacts are written.
 * Files here are never resolvable through download endpoints.
 */
const STAGING_DIR = path.join(process.cwd(), 'storage', 'exports', '.staging');

/**
 * Public directory where finalized artifacts live. Only files that have
 * been atomically moved here are exposed through download endpoints.
 */
const PUBLIC_DIR = path.join(process.cwd(), 'storage', 'exports');

@Injectable()
export class ExportsService {
  private readonly logger = new Logger(ExportsService.name);

  constructor(
    @InjectRepository(BulkExport)
    private readonly exportRepo: Repository<BulkExport>,
    @InjectQueue(EXPORT_QUEUE)
    private readonly exportQueue: Queue,
    private readonly taxReportValidator: TaxReportTotalValidatorService,
  ) {}

  async initiate(userId: string, dto: InitiateExportDto): Promise<BulkExport> {
    // Rate-limit: max active exports per user
    const activeCount = await this.exportRepo.count({
      where: [
        { userId, status: ExportStatus.PENDING },
        { userId, status: ExportStatus.PROCESSING },
      ],
    });

    if (activeCount >= MAX_ACTIVE_EXPORTS) {
      throw new HttpException(
        `You already have ${activeCount} active exports. Please wait for them to complete.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const exportJob = this.exportRepo.create({
      userId,
      type: dto.type,
      format: dto.format ?? ExportFormat.CSV,
      status: ExportStatus.PENDING,
      filters: {
        startDate: dto.startDate,
        endDate: dto.endDate,
        ...dto.filters,
      },
    });

    const saved = await this.exportRepo.save(exportJob);

    await this.exportQueue.add(
      EXPORT_JOB,
      { exportId: saved.id },
      {
        priority: 100, // NORMAL
        attempts: 3,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 20,
        removeOnFail: 10,
      },
    );

    this.logger.log(`Export ${saved.id} queued for user ${userId}`);
    return saved;
  }

  async findOne(userId: string, exportId: string): Promise<BulkExport> {
    const exportJob = await this.exportRepo.findOne({ where: { id: exportId } });
    if (!exportJob) throw new NotFoundException(`Export ${exportId} not found`);
    if (exportJob.userId !== userId) throw new ForbiddenException();
    return exportJob;
  }

  async listForUser(userId: string): Promise<BulkExport[]> {
    return this.exportRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }

  /**
   * Returns the private staging path for an export. Generators must write
   * their output here; the artifact is not downloadable until finalized.
   */
  getStagingPath(exportId: string, format: ExportFormat): string {
    const ext = format === ExportFormat.CSV ? 'csv' : 'json';
    return path.join(STAGING_DIR, `${exportId}.${ext}`);
  }

  /**
   * Called by the queue processor once the file is ready.
   * Atomically finalizes the staged artifact (rename into the public
   * directory) and only then generates a signed temporary download URL.
   * If the staged file is missing or empty, the export is marked failed
   * and no download URL is exposed.
   */
  async markCompleted(exportId: string, rowCount: number): Promise<void> {
    const exportJob = await this.exportRepo.findOne({ where: { id: exportId } });
    if (!exportJob) throw new NotFoundException(`Export ${exportId} not found`);

    // Tax reports must reconcile against authoritative ledger aggregates
    // before they can be marked complete. Fail closed on mismatch/missing data.
    if (exportJob.type === ExportType.TAX_REPORT) {
      try {
        await this.taxReportValidator.validateBeforeCompletion(exportId);
      } catch (err) {
        if (err instanceof TaxReportValidationError) {
          await this.markFailed(
            exportId,
            `${err.message} [diagnosticId=${err.diagnosticId}] ` +
              `mismatches=${JSON.stringify(err.mismatches)} ` +
              `missingAggregates=${JSON.stringify(err.missingAggregates)}`,
          );
          return;
        }
        throw err;
      }
    }

    const stagedPath = this.getStagingPath(exportId, exportJob.format);
    const finalPath = path.join(PUBLIC_DIR, path.basename(stagedPath));

    try {
      const stat = await fs.promises.stat(stagedPath);
      if (!stat.isFile() || stat.size === 0) {
        throw new Error('Staged artifact is missing or empty');
      }

      await fs.promises.mkdir(PUBLIC_DIR, { recursive: true });
      // Atomic finalization: rename within the same filesystem is atomic,
      // so the artifact becomes visible only once fully written.
      await fs.promises.rename(stagedPath, finalPath);
    } catch (err) {
      await this.markFailed(exportId, `Finalization failed: ${(err as Error).message}`);
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const urlExpiresAt = new Date(Date.now() + URL_TTL_MS);
    const downloadUrl = `/api/v1/exports/${exportId}/download?token=${token}`;

    await this.exportRepo.update(exportId, {
      status: ExportStatus.COMPLETED,
      downloadUrl,
      urlExpiresAt,
      rowCount,
    });

    this.logger.log(`Export ${exportId} completed with ${rowCount} rows`);
  }

  async markFailed(exportId: string, errorMessage: string): Promise<void> {
    // Clean up any partial staged artifact so restarts do not resume from
    // an incomplete file.
    const exportJob = await this.exportRepo.findOne({ where: { id: exportId } });
    if (exportJob) {
      const stagedPath = this.getStagingPath(exportId, exportJob.format);
      await fs.promises.rm(stagedPath, { force: true }).catch(() => undefined);
    }

    await this.exportRepo.update(exportId, {
      status: ExportStatus.FAILED,
      errorMessage,
    });
    this.logger.error(`Export ${exportId} failed: ${errorMessage}`);
  }

  async markProcessing(exportId: string): Promise<void> {
    await this.exportRepo.update(exportId, { status: ExportStatus.PROCESSING });
  }

  /**
   * Validate download token and return export if valid.
   * Incomplete artifacts are never resolvable: the export must be COMPLETED
   * and its finalized file must exist in the public directory.
   */
  async validateDownload(userId: string, exportId: string, token: string): Promise<BulkExport> {
    const exportJob = await this.findOne(userId, exportId);

    if (exportJob.status !== ExportStatus.COMPLETED) {
      throw new NotFoundException('Export is not ready for download');
    }

    if (!exportJob.urlExpiresAt || exportJob.urlExpiresAt < new Date()) {
      throw new ForbiddenException('Download URL has expired');
    }

    const expectedToken = exportJob.downloadUrl?.split('token=')[1];
    if (!expectedToken || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken))) {
      throw new ForbiddenException('Invalid download token');
    }

    const finalPath = path.join(PUBLIC_DIR, path.basename(this.getStagingPath(exportId, exportJob.format)));
    try {
      const stat = await fs.promises.stat(finalPath);
      if (!stat.isFile() || stat.size === 0) {
        throw new Error('missing');
      }
    } catch {
      throw new NotFoundException('Export artifact is not available');
    }

    return exportJob;
  }
}

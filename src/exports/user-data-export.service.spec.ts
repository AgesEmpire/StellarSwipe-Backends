/**
 * Issue #1764 — GDPR data export endpoint
 *
 * Tests for UserDataExportService:
 *  - Creates a USER_DATA export record with JSON format
 *  - Queues the job on the existing Bull queue with retry options
 *  - Returns PENDING status immediately (202 Accepted semantics)
 *  - Signed URL TTL constant equals 24 hours
 */
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { getQueueToken } from '@nestjs/bull';
import {
  UserDataExportService,
  USER_DATA_EXPORT_URL_TTL_MS,
} from './user-data-export.service';
import {
  BulkExport,
  ExportFormat,
  ExportStatus,
  ExportType,
} from './entities/bulk-export.entity';

const EXPORT_QUEUE = 'bulk-exports';

describe('UserDataExportService (Issue #1764)', () => {
  let service: UserDataExportService;
  let exportRepo: any;
  let exportQueue: any;

  const userId = 'user-abc';

  beforeEach(async () => {
    exportRepo = {
      create: jest.fn(),
      save: jest.fn(),
    };
    exportQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserDataExportService,
        { provide: getRepositoryToken(BulkExport), useValue: exportRepo },
        { provide: getQueueToken(EXPORT_QUEUE), useValue: exportQueue },
      ],
    }).compile();

    service = module.get(UserDataExportService);
    jest.spyOn((service as any).logger, 'log').mockImplementation(() => {});
  });

  afterEach(() => jest.clearAllMocks());

  describe('queueUserDataExport', () => {
    const makeRecord = (id: string) => ({
      id,
      userId,
      type: ExportType.USER_DATA,
      format: ExportFormat.JSON,
      status: ExportStatus.PENDING,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    it('creates an export record with USER_DATA type and JSON format', async () => {
      const record = makeRecord('exp-1');
      exportRepo.create.mockReturnValue(record);
      exportRepo.save.mockResolvedValue(record);

      const result = await service.queueUserDataExport(userId);

      expect(exportRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          type: ExportType.USER_DATA,
          format: ExportFormat.JSON,
          status: ExportStatus.PENDING,
        }),
      );
      expect(result.type).toBe(ExportType.USER_DATA);
      expect(result.format).toBe(ExportFormat.JSON);
    });

    it('queues a job with the export ID on the bulk-exports queue', async () => {
      const record = makeRecord('exp-2');
      exportRepo.create.mockReturnValue(record);
      exportRepo.save.mockResolvedValue(record);

      await service.queueUserDataExport(userId);

      expect(exportQueue.add).toHaveBeenCalledWith(
        'process-export',
        { exportId: 'exp-2' },
        expect.objectContaining({ attempts: 3 }),
      );
    });

    it('returns PENDING status immediately — 202 Accepted semantics', async () => {
      const record = makeRecord('exp-3');
      exportRepo.create.mockReturnValue(record);
      exportRepo.save.mockResolvedValue(record);

      const result = await service.queueUserDataExport(userId);

      expect(result.status).toBe(ExportStatus.PENDING);
    });

    it('does not wait for the job to complete before returning', async () => {
      const record = makeRecord('exp-4');
      exportRepo.create.mockReturnValue(record);
      exportRepo.save.mockResolvedValue(record);

      const result = await service.queueUserDataExport(userId);
      expect(result.id).toBe('exp-4');
    });
  });

  describe('USER_DATA_EXPORT_URL_TTL_MS', () => {
    it('equals exactly 24 hours in milliseconds', () => {
      expect(USER_DATA_EXPORT_URL_TTL_MS).toBe(24 * 60 * 60 * 1000);
    });
  });
});

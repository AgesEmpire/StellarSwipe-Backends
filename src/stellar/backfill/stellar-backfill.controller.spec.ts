import { StellarBackfillController } from './stellar-backfill.controller';
import { StartBackfillDto } from './dto/start-backfill.dto';
import { BackfillJobSnapshot } from './backfill.types';

function snapshot(id = 'job-1'): BackfillJobSnapshot {
  return {
    id,
    status: 'running',
    cancelRequested: false,
    options: {
      pageSize: 50,
      concurrency: 2,
      maxPagesPerRange: 100,
      maxRetries: 3,
      retryBaseDelayMs: 250,
      retryMaxDelayMs: 30000,
    },
    createdAt: '2026-12-19T10:00:00.000Z',
    startedAt: null,
    completedAt: null,
    totalPagesProcessed: 0,
    totalEventsProcessed: 0,
    ranges: [],
    errors: [],
  };
}

describe('StellarBackfillController', () => {
  let service: {
    startJob: jest.Mock;
    listJobs: jest.Mock;
    getJob: jest.Mock;
    cancelJob: jest.Mock;
  };
  let controller: StellarBackfillController;

  beforeEach(() => {
    service = {
      startJob: jest.fn(() => snapshot()),
      listJobs: jest.fn(() => [snapshot()]),
      getJob: jest.fn(() => snapshot('job-2')),
      cancelJob: jest.fn(() => ({ ...snapshot('job-2'), status: 'cancelling' })),
    };
    controller = new StellarBackfillController(service as any);
  });

  it('starts or resumes a job with the submitted dto', () => {
    const dto: StartBackfillDto = {
      jobId: 'job-1',
      ranges: [{ source: 'account_transactions', target: 'GACCOUNT' }],
    };

    const result = controller.start(dto);

    expect(service.startJob).toHaveBeenCalledWith(dto);
    expect(result.id).toBe('job-1');
  });

  it('lists jobs', () => {
    const result = controller.list();

    expect(service.listJobs).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(1);
  });

  it('gets a job by id', () => {
    const result = controller.get('job-2');

    expect(service.getJob).toHaveBeenCalledWith('job-2');
    expect(result.id).toBe('job-2');
  });

  it('cancels a job by id', () => {
    const result = controller.cancel('job-2');

    expect(service.cancelJob).toHaveBeenCalledWith('job-2');
    expect(result.status).toBe('cancelling');
  });
});

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { BackfillJobSnapshot } from './backfill.types';
import { StartBackfillDto } from './dto/start-backfill.dto';
import { StellarBackfillService } from './stellar-backfill.service';

@ApiTags('Stellar Backfill')
@Controller('api/v1/stellar/backfill')
export class StellarBackfillController {
  constructor(private readonly backfill: StellarBackfillService) {}

  @Post('jobs')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Start or resume a bounded historical Stellar backfill job',
    description:
      'Accepts cursor-bounded ranges for account transactions, account effects, or contract events. Reusing a paused job id resumes from persisted checkpoints.',
  })
  @ApiBody({ type: StartBackfillDto })
  @ApiResponse({ status: 202, description: 'Backfill job accepted' })
  @ApiResponse({ status: 400, description: 'Invalid backfill ranges or options' })
  @ApiResponse({ status: 409, description: 'Backfill job id is already running or completed' })
  start(@Body() dto: StartBackfillDto): BackfillJobSnapshot {
    return this.backfill.startJob(dto);
  }

  @Get('jobs')
  @ApiOperation({ summary: 'List backfill jobs' })
  @ApiResponse({ status: 200, description: 'Backfill job snapshots' })
  list(): BackfillJobSnapshot[] {
    return this.backfill.listJobs();
  }

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Report progress and per-range errors for a backfill job' })
  @ApiParam({ name: 'jobId', description: 'Backfill job id' })
  @ApiResponse({ status: 200, description: 'Backfill job snapshot' })
  @ApiResponse({ status: 404, description: 'Backfill job not found' })
  get(@Param('jobId') jobId: string): BackfillJobSnapshot {
    return this.backfill.getJob(jobId);
  }

  @Post('jobs/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Cancel a running or paused backfill job' })
  @ApiParam({ name: 'jobId', description: 'Backfill job id' })
  @ApiResponse({ status: 202, description: 'Cancellation requested' })
  @ApiResponse({ status: 404, description: 'Backfill job not found' })
  @ApiResponse({ status: 409, description: 'Backfill job has already finished' })
  cancel(@Param('jobId') jobId: string): BackfillJobSnapshot {
    return this.backfill.cancelJob(jobId);
  }
}

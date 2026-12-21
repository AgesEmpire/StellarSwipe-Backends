import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { FeeEstimateQueryDto } from './fee-estimate.dto';
import { FeeEstimateResult, FeeEstimateService } from './fee-estimate.service';

@ApiTags('Stellar Fees')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('api/v1/stellar/fees')
export class FeeEstimateController {
  constructor(private readonly fees: FeeEstimateService) {}

  /**
   * #1611 — Read-only. Always 200: stale fee data is `status: "stale"` and
   * an upstream outage is `status: "unavailable"`, not an HTTP error.
   */
  @Get('estimate')
  @ApiOperation({ summary: 'Estimate the fee for a transaction on the configured Stellar network' })
  @ApiResponse({
    status: 200,
    description:
      'Fee estimate in stroops with source ledger timestamp, network and status (fresh / stale / unavailable). ' +
      'Never the final network fee, which is only known after inclusion.',
  })
  @ApiResponse({ status: 400, description: 'Invalid operation count or priority' })
  estimate(@Query() query: FeeEstimateQueryDto): Promise<FeeEstimateResult> {
    return this.fees.estimate({
      operationCount: query.operations ?? 1,
      priority: query.priority,
    });
  }
}

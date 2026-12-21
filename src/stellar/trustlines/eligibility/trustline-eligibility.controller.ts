import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { TrustlineEligibilityQueryDto } from './trustline-eligibility.dto';
import { TrustlineEligibilityResult, TrustlineEligibilityService } from './trustline-eligibility.service';

@ApiTags('Trustlines')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('api/v1/trustlines')
export class TrustlineEligibilityController {
  constructor(private readonly eligibility: TrustlineEligibilityService) {}

  /**
   * #1603 — Read-only check; never signs or submits anything. Always 200:
   * an upstream outage is reported as `status: "unknown"` with a reason
   * code, not as an HTTP error.
   */
  @Post('eligibility')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check whether an account can transact in an issued asset' })
  @ApiResponse({ status: 200, description: 'eligible / ineligible / unknown with reason codes and trustline context' })
  @ApiResponse({ status: 400, description: 'Invalid account, asset or amount' })
  check(@Body() body: TrustlineEligibilityQueryDto): Promise<TrustlineEligibilityResult> {
    return this.eligibility.check({
      accountId: body.publicKey,
      assetCode: body.assetCode,
      assetIssuer: body.assetIssuer,
      side: body.side,
      amount: body.amount,
    });
  }
}

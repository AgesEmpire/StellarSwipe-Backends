import {
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
  Req,
  Body,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  DefaultValuePipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { GeoBlockService } from './geo-blocking/geo-block.service';
import { SanctionsScreeningService } from './geo-blocking/sanctions-screening.service';
import { ComplianceReportingService } from './compliance-reporting.service';
import { ComplianceService } from './compliance.service';
import { ComplianceRuleEngineService } from './rule-engine/compliance-rule-engine.service';
import { EvaluateTradeDto } from './rule-engine/dto/evaluate-trade.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ExportRequestDto } from './dto/export-request.dto';
import { ComplianceReportDto } from './dto/compliance-report.dto';
import { ScreenUserDto, ScreenWalletDto } from './dto/screen-user.dto';

@ApiTags('compliance')
@Controller('compliance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class ComplianceController {
  constructor(
    private geoBlockService: GeoBlockService,
    private sanctionsService: SanctionsScreeningService,
    private reportingService: ComplianceReportingService,
    private complianceService: ComplianceService,
    private ruleEngineService: ComplianceRuleEngineService,
  ) {}

  @Post('export/user-data')
  @HttpCode(HttpStatus.ACCEPTED)
  async exportUserData(@Req() req: any, @Body() dto: ExportRequestDto) {
    const userId = req.user.id;
    const exportResult = await this.complianceService.exportUserData(
      userId,
      dto.format,
    );

    return {
      message: 'Export initiated successfully',
      format: dto.format,
      expiresIn: exportResult.expiresIn,
      downloadUrl: `/compliance/download?token=${exportResult.signedUrl}`,
    };
  }

  @Post('reports/generate')
  async generateReport(@Body() dto: ComplianceReportDto) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);

    const report = await this.complianceService.generateComplianceReport(
      dto.type,
      startDate,
      endDate,
    );

    return {
      reportType: dto.type,
      period: { startDate: dto.startDate, endDate: dto.endDate },
      data: report,
      generatedAt: new Date().toISOString(),
    };
  }

  @Get('blocked-countries')
  getBlockedCountries(): { countries: string[] } {
    return {
      countries: this.geoBlockService.getBlockedCountries(),
    };
  }

  @Get('check-ip')
  async checkIP(@Query('ip') ip: string) {
    const location = await this.geoBlockService.getGeoLocation(ip);
    const isBlocked = this.geoBlockService.isBlocked(location.countryCode);

    return {
      ...location,
      isBlocked,
    };
  }

  @Post('screen-wallet')
  async screenWallet(@Body() dto: ScreenWalletDto) {
    return this.sanctionsService.screenWalletAddress(dto.address);
  }

  @Post('screen-user')
  async screenUser(
    @Body() data: ScreenUserDto,
  ) {
    return this.sanctionsService.screenUser(data);
  }

  @Get('stats')
  getComplianceStats() {
    return {
      blockedCountries: this.geoBlockService.getBlockedCountries().length,
      blockedWallets: this.sanctionsService.getBlockedWalletsCount(),
      blockedEmails: this.sanctionsService.getBlockedEmailsCount(),
    };
  }

  @Get('report')
  async getComplianceReport(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
  ) {
    const start = startDate
      ? new Date(startDate)
      : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const end = endDate ? new Date(endDate) : new Date();

    return this.reportingService.generateReport(start, end);
  }

  @Get('recent-blocks')
  async getRecentBlocks(@Query('limit') limit?: number) {
    return this.reportingService.getRecentBlocks(
      limit ? parseInt(limit as any) : 100,
    );
  }

  @Get('health')
  async healthCheck() {
    return {
      status: 'ok',
      geoBlocking: 'active',
      sanctionsScreening: 'active',
      dataExport: 'active',
      ruleEngine: 'active',
      timestamp: new Date().toISOString(),
    };
  }

  // ── Rule Engine endpoints ──────────────────────────────────────────────────

  /**
   * Evaluate trade eligibility without executing the trade.
   * Returns the full rule-by-rule breakdown and a persisted decision ID.
   */
  @Post('rule-engine/evaluate')
  @HttpCode(HttpStatus.OK)
  async evaluateTradeEligibility(
    @Req() req: any,
    @Body() dto: EvaluateTradeDto,
  ) {
    const userId = dto.userId ?? req.user.id;
    const ipAddress = dto.ipAddress ?? req.ip;
    return this.ruleEngineService.previewTradeEligibility({
      userId,
      amount: dto.amount,
      asset: dto.asset,
      counterAsset: dto.counterAsset,
      ipAddress,
    });
  }

  /**
   * Retrieve the compliance decision audit log for a specific user.
   */
  @Get('rule-engine/decisions/:userId')
  async getDecisionsForUser(
    @Param('userId') userId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.ruleEngineService.getDecisionsForUser(userId, limit, offset);
  }
}

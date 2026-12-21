import { Controller, Get, Post, Delete, UseGuards, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { WalletStatusService } from './wallet-status.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentWallet } from '../common/decorators/current-wallet.decorator';
import { XlmBalanceBreakdownService } from './xlm-balance-breakdown.service';
import { XlmBalanceBreakdownDto } from './dto/xlm-balance-breakdown.dto';

@ApiTags('wallet')
@Controller('wallet')
export class WalletStatusController {
  constructor(
    private readonly walletStatusService: WalletStatusService,
    private readonly balanceBreakdownService: XlmBalanceBreakdownService,
  ) {}

  /** #1601 — current vs reserved vs spendable XLM for the authenticated wallet. */
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Get('balance-breakdown')
  @ApiOperation({ summary: 'Break down the authenticated wallet\'s XLM into current, reserved and spendable amounts' })
  @ApiOkResponse({ type: XlmBalanceBreakdownDto })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'Account is not funded on the configured Stellar network' })
  @ApiResponse({ status: 503, description: 'Horizon is unavailable; no partial figures are returned' })
  getBalanceBreakdown(@CurrentWallet() walletAddress: string): Promise<XlmBalanceBreakdownDto> {
    return this.balanceBreakdownService.getBreakdown(walletAddress);
  }

  @Get('status')
  getStatus(
    @Query('sessionId') sessionId: string,
    @Query('walletAddress') walletAddress: string,
    @Query('walletProvider') walletProvider: string,
  ) {
    return this.walletStatusService.getStatus(sessionId, walletAddress, walletProvider);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('refresh')
  refresh(
    @CurrentWallet() walletAddress: string,
    @Query('sessionId') sessionId: string,
  ) {
    return this.walletStatusService.refresh(sessionId, walletAddress);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Delete('disconnect')
  disconnect(@Query('sessionId') sessionId: string) {
    return this.walletStatusService.disconnect(sessionId);
  }
}

import { Controller, Get, Injectable, Logger, Module, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { OwnershipGuard } from '../../common/guards/ownership.guard';
import { CheckOwnership } from '../../common/decorators/check-ownership.decorator';
import { RequireScopes } from '../../api-keys/decorators/require-scopes.decorator';
import { ApiKeyScope } from '../../api-keys/enums/api-key-scope.enum';
import { StellarConfigService } from '../../config/stellar.service';
import { Trade } from '../entities/trade.entity';
import { HorizonSettlementLedgerReader, SETTLEMENT_LEDGER_READER } from './settlement-ledger.reader';
import { TransactionSettlementStatus } from './transaction-settlement-status.entity';
import { SettlementStatusView, TransactionSettlementService } from './transaction-settlement.service';

/** GET /trades/:tradeId/settlement-status — finality-aware settlement progress (#1612). */
@Controller('trades')
export class TransactionSettlementController {
  constructor(private readonly settlement: TransactionSettlementService) {}

  @Get(':tradeId/settlement-status')
  @UseGuards(JwtAuthGuard, OwnershipGuard)
  @CheckOwnership('tradeId', Trade)
  @RequireScopes(ApiKeyScope.TRADES_READ)
  getSettlementStatus(
    @Param('tradeId', ParseUUIDPipe) tradeId: string,
  ): Promise<SettlementStatusView> {
    return this.settlement.getStatusForTrade(tradeId);
  }
}

/** Advances submitted/included transactions in the background. */
@Injectable()
export class SettlementStatusRefreshJob {
  private readonly logger = new Logger(SettlementStatusRefreshJob.name);
  private running = false;

  constructor(private readonly settlement: TransactionSettlementService) {}

  @Interval(15_000)
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.settlement.refreshPending();
    } catch (error) {
      this.logger.warn(`Settlement refresh sweep failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([TransactionSettlementStatus, Trade]), ConfigModule],
  controllers: [TransactionSettlementController],
  providers: [
    StellarConfigService,
    TransactionSettlementService,
    SettlementStatusRefreshJob,
    { provide: SETTLEMENT_LEDGER_READER, useClass: HorizonSettlementLedgerReader },
  ],
  exports: [TransactionSettlementService],
})
export class SettlementStatusModule {}

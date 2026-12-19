import { Module } from '@nestjs/common';
import { Horizon } from '@stellar/stellar-sdk';
import { WalletStatusService } from './wallet-status.service';
import { WalletStatusController } from './wallet-status.controller';
import { AuthModule } from '../auth/auth.module';
import { StellarConfigService } from '../config/stellar.service';
import {
  WALLET_HORIZON_SERVER,
  XlmBalanceBreakdownService,
} from './xlm-balance-breakdown.service';

@Module({
  imports: [AuthModule],
  controllers: [WalletStatusController],
  providers: [
    WalletStatusService,
    StellarConfigService,
    XlmBalanceBreakdownService,
    {
      provide: WALLET_HORIZON_SERVER,
      inject: [StellarConfigService],
      useFactory: (stellarConfig: StellarConfigService) =>
        new Horizon.Server(stellarConfig.horizonUrl),
    },
  ],
  exports: [WalletStatusService, XlmBalanceBreakdownService],
})
export class WalletModule {}

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { APP_FILTER } from '@nestjs/core';
import { StellarConfigService } from '../config/stellar.service';
import { CacheModule } from '../cache/cache.module';
import { AccountManagerService } from './account/account-manager.service';
import { ReserveCalculatorService } from './account/reserve-calculator.service';
import { SequenceAllocationService } from './account/sequence-allocation.service';
import { TrustlineService } from './trustlines/trustline.service';
import { TrustlineController } from './trustlines/trustline.controller';
import { HorizonStreamController } from './services/horizon-stream.controller';
import { HorizonStreamService } from './services/horizon-stream.service';
import { EventProcessorService } from './services/event-processor.service';
import { StellarIntegrationService } from './services/stellar-integration.service';
import { StellarProviderService } from './services/stellar-provider.service';
import { HorizonEndpointSelectorService } from './services/horizon-endpoint-selector.service';
import { WalletBalanceSyncJob } from './jobs/wallet-balance-sync.job';
import { User } from '../users/entities/user.entity';
import { OnChainEvent } from './entities/on-chain-event.entity';
import { IngestionCheckpoint } from './entities/ingestion-checkpoint.entity';
import { SubmittedOperation } from './entities/submitted-operation.entity';
import { TransactionAttempt } from './entities/transaction-attempt.entity';
import { OnChainSyncService } from './on-chain-sync.service';
import { OnChainSyncJob } from './on-chain-sync.job';
import { StellarTxReconciliationService } from './reconciliation/stellar-tx-reconciliation.service';
import { StellarTxReconciliationJob } from './reconciliation/stellar-tx-reconciliation.job';
import { TransactionAttemptService } from './reconciliation/transaction-attempt.service';
import { FeeBumpModule } from './fee-bump/fee-bump.module';
import { ClaimableBalanceModule } from './claimable-balance/claimable-balance.module';
import { SponsoredReservesModule } from './sponsored-reserves/sponsored-reserves.module';
import { SorobanSimulationModule } from './soroban/soroban-simulation.module';
import { HorizonExceptionFilter } from './errors/horizon-error.filter';
import { HttpRetryModule } from '../http/http.module';
import { StellarRpcCircuitService } from './rpc-circuit/stellar-rpc-circuit.service';
import { TrustlineEligibilityService } from './trustlines/eligibility/trustline-eligibility.service';
import { TrustlineEligibilityController } from './trustlines/eligibility/trustline-eligibility.controller';
import { FeeEstimateService } from './fees/fee-estimate.service';
import { FeeEstimateController } from './fees/fee-estimate.controller';

@Module({
  imports: [
    ConfigModule,
    EventEmitterModule.forRoot(),
    CacheModule,
    ScheduleModule.forRoot(),
    TypeOrmModule.forFeature([
      User,
      OnChainEvent,
      IngestionCheckpoint,
      SubmittedOperation,
      TransactionAttempt,
    ]),
    FeeBumpModule,
    ClaimableBalanceModule,
    SponsoredReservesModule,
    SorobanSimulationModule,
    HttpRetryModule,
  ],
  controllers: [
    TrustlineController,
    TrustlineEligibilityController,
    HorizonStreamController,
    FeeEstimateController,
  ],
  providers: [
    StellarConfigService,
    ReserveCalculatorService,
    SequenceAllocationService,
    AccountManagerService,
    TrustlineService,
    HorizonStreamService,
    EventProcessorService,
    StellarIntegrationService,
    StellarRpcCircuitService,
    StellarProviderService,
    TrustlineEligibilityService,
    FeeEstimateService,
    HorizonEndpointSelectorService,
    WalletBalanceSyncJob,
    OnChainSyncService,
    OnChainSyncJob,
    TransactionAttemptService,
    StellarTxReconciliationService,
    StellarTxReconciliationJob,
    { provide: APP_FILTER, useClass: HorizonExceptionFilter },
  ],
  exports: [
    StellarConfigService,
    AccountManagerService,
    SequenceAllocationService,
    TrustlineService,
    ReserveCalculatorService,
    HorizonStreamService,
    EventProcessorService,
    StellarIntegrationService,
    StellarProviderService,
    StellarRpcCircuitService,
    TrustlineEligibilityService,
    FeeEstimateService,
    HorizonEndpointSelectorService,
    WalletBalanceSyncJob,
    OnChainSyncService,
    TransactionAttemptService,
    FeeBumpModule,
    ClaimableBalanceModule,
    SponsoredReservesModule,
  ],
})
export class StellarModule {}

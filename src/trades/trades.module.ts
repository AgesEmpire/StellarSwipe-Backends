import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ConfigService } from '@nestjs/config';
import { Trade } from './entities/trade.entity';
import { CopyPolicyModule } from './copy-policy/copy-policy.module';
import { PositionLifecycleModule } from './position-lifecycle/position-lifecycle.module';
import { SettlementStatusModule } from './settlement-status/settlement-status.module';
import { TradeQuoteModule } from './quotes/trade-quote.module';
import { SignalExecutionEligibilityModule } from './execution-eligibility/signal-execution-eligibility.recorder';
import { AdvancedOrder } from './entities/advanced-order.entity';
import { TradesController } from './trades.controller';
import { AdvancedOrdersController } from './advanced-orders.controller';
import { LimitOrderController } from './limit-order.controller';
import { LimitOrderService } from './limit-order.service';
import { TradesService } from './trades.service';
import { RiskManagerService } from './services/risk-manager.service';
import { TradeExecutorService } from './services/trade-executor.service';
import { OcoOrderService } from './services/oco-order.service';
import { IcebergOrderService } from './services/iceberg-order.service';
import { StellarConfigService } from '../config/stellar.service';
import { RiskManagerModule } from '../risk/risk-manager.module';
import { ComplianceModule } from '../compliance/compliance.module';
import { SdexModule } from '../sdex/sdex.module';
import { SorobanModule } from '../soroban/soroban.module';
import { Signal } from '../signals/entities/signal.entity';
import { BullModule } from '@nestjs/bull';
import { WebsocketModule } from '../websocket/websocket.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TxMonitorService } from './services/tx-monitor.service';
import { MonitorTransactionsJob } from './jobs/monitor-transactions.job';
import { PartialCloseService } from './partial-close/partial-close.service';
import { TradeHistoryService } from './trade-history.service';
import { TradeOutcomeService } from './trade-outcome.service';
import { TradeAuditService } from './trade-audit.service';
import { ConfirmationPollingService } from './services/confirmation-polling.service';
import { AuditModule } from '../audit-log/audit.module';
import { TradeExecutionOrchestratorService } from './services/trade-execution-orchestrator.service';
import { SwipeController } from './swipe/swipe.controller';
import { SwipeService } from './swipe/swipe.service';
import { MarketOrderService } from './services/market-order.service';
import { MarketOrderController } from './market-order.controller';
import { BatchOrderService } from './batch-order.service';
import { TradeRetryService } from './services/trade-retry.service';
import { TradeRetryController } from './trade-retry.controller';
import { TradeSagaOrchestrator } from './saga/trade-saga.orchestrator';
import { TradeSagaStepsFactory } from './saga/trade-saga.steps';
import { TradeSagaService } from './saga/trade-saga.service';
import { TradeSagaEntity } from './saga/trade-saga.entity';
import { TRADE_CQRS_HANDLERS } from './cqrs';
import {
  NotificationPreferencesClientService,
  NOTIFICATION_TCP_CLIENT,
} from './services/notification-preferences-client.service';
import { CanaryRoutingModule } from './canary/canary-routing.module';
import { SlippageGuardService } from './services/slippage-guard.service';
import { ScheduleModule } from '@nestjs/schedule';
import { TradeDlqProcessor } from './jobs/trade-dlq.processor';
import { TradeDlqService } from './services/trade-dlq.service';
import { TradeDlqController } from './trade-dlq.controller';
import { TradeDlqMetricsService } from './services/trade-dlq-metrics.service';
import { TradeDlqCleanupService } from './services/trade-dlq-cleanup.service';
import { DeadLetterService, DEAD_LETTER_QUEUE } from '../jobs/dead-letter.service';
import { AtomicTransactionHelper } from '../common/database/atomic-transaction.helper';
import { DataLoaderModule } from '../common/dataloader/dataloader.module';
import { AuthorizationModule } from '../authorization/authorization.module';

@Module({
  imports: [
    CopyPolicyModule,
    PositionLifecycleModule,
    SettlementStatusModule,
    TradeQuoteModule,
    SignalExecutionEligibilityModule,
    CqrsModule,
    TypeOrmModule.forFeature([Trade, AdvancedOrder, Signal, TradeSagaEntity]),
    RiskManagerModule,
    ComplianceModule,
    SdexModule,
    SorobanModule,
    BullModule.registerQueue({ name: 'transactions' }),
    BullModule.registerQueue({ name: DEAD_LETTER_QUEUE }),
    ScheduleModule.forRoot(),
    WebsocketModule,
    AuditModule,
    AuthorizationModule,
    NotificationsModule,
    CanaryRoutingModule,
    DataLoaderModule,
    ClientsModule.registerAsync([
      {
        name: NOTIFICATION_TCP_CLIENT,
        inject: [ConfigService],
        useFactory: (cfg: ConfigService) => ({
          transport: Transport.TCP,
          options: {
            host: cfg.get<string>('NOTIFICATION_TCP_HOST', 'localhost'),
            port: cfg.get<number>('NOTIFICATION_TCP_PORT', 3001),
          },
        }),
      },
    ]),
  ],
  controllers: [TradesController, AdvancedOrdersController, LimitOrderController, SwipeController, MarketOrderController, TradeRetryController, TradeDlqController],
  providers: [
    TradesService,
    MarketOrderService,
    BatchOrderService,
    RiskManagerService,
    TradeExecutorService,
    StellarConfigService,
    TxMonitorService,
    MonitorTransactionsJob,
    OcoOrderService,
    IcebergOrderService,
    PartialCloseService,
    TradeHistoryService,
    TradeOutcomeService,
    LimitOrderService,
    TradeExecutionOrchestratorService,
    SwipeService,
    TradeRetryService,
    TradeSagaOrchestrator,
    TradeSagaStepsFactory,
    TradeSagaService,
    NotificationPreferencesClientService,
    SlippageGuardService,
    TradeDlqProcessor,
    TradeDlqService,
    TradeDlqMetricsService,
    TradeDlqCleanupService,
    DeadLetterService,
    AtomicTransactionHelper,
    ...TRADE_CQRS_HANDLERS,
  ],
  exports: [
    TradesService,
    RiskManagerService,
    OcoOrderService,
    IcebergOrderService,
    PartialCloseService,
    TradeHistoryService,
    TradeOutcomeService,
    TradeAuditService,
    ConfirmationPollingService,
    TradeExecutionOrchestratorService,
    TradeRetryService,
    TradeExecutorService,
    TradeSagaService,
    NotificationPreferencesClientService,
    SlippageGuardService,
  ],
})
export class TradesModule {}

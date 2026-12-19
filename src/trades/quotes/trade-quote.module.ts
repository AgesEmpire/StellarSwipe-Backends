import { Controller, Get, Module, Query, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import { IsIn, IsNotEmpty, IsNumber, IsPositive, IsString, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RequireScopes } from '../../api-keys/decorators/require-scopes.decorator';
import { ApiKeyScope } from '../../api-keys/enums/api-key-scope.enum';
import { StellarConfigService } from '../../config/stellar.service';
import { HorizonOrderbookTradeQuoteSource, HorizonRecentTradesQuoteSource } from './horizon-quote.sources';
import { QuoteSnapshot } from './entities/quote-snapshot.entity';
import { QuoteSnapshotController } from './quote-snapshot.controller';
import { QuoteSnapshotService } from './quote-snapshot.service';
import {
  QuoteSide,
  TRADE_QUOTE_SOURCES,
  TradeQuoteResponse,
  TradeQuoteService,
} from './trade-quote.service';

export class TradeQuoteQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  baseAsset!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  counterAsset!: string;

  @IsIn(['buy', 'sell'])
  side!: QuoteSide;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 7 })
  @IsPositive()
  amount!: number;
}

/**
 * GET /trades/quotes/estimate — quote with selected-source and fallback details (#1618).
 * Two segments so it cannot be captured by TradesController's GET /trades/:tradeId.
 */
@UseGuards(JwtAuthGuard)
@Controller('trades')
export class TradeQuoteController {
  constructor(private readonly quotes: TradeQuoteService) {}

  @Get('quotes/estimate')
  @RequireScopes(ApiKeyScope.TRADES_READ)
  getQuote(@Query() query: TradeQuoteQueryDto): Promise<TradeQuoteResponse> {
    return this.quotes.getQuote(query);
  }
}

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forFeature([QuoteSnapshot]),
  ],
  controllers: [TradeQuoteController, QuoteSnapshotController],
  providers: [
    StellarConfigService,
    HorizonOrderbookTradeQuoteSource,
    HorizonRecentTradesQuoteSource,
    {
      // Priority order: the first entry is the preferred source.
      provide: TRADE_QUOTE_SOURCES,
      inject: [HorizonOrderbookTradeQuoteSource, HorizonRecentTradesQuoteSource],
      useFactory: (
        orderbook: HorizonOrderbookTradeQuoteSource,
        recentTrades: HorizonRecentTradesQuoteSource,
      ) => [orderbook, recentTrades],
    },
    TradeQuoteService,
    QuoteSnapshotService,
  ],
  exports: [TradeQuoteService, QuoteSnapshotService],
})
export class TradeQuoteModule {}

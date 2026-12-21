import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PriceOracleService } from './price-oracle.service';
import { GetPriceDto } from './dto/get-price.dto';
import { CircuitBreakerService } from '../http/circuit-breaker.service';

@ApiTags('prices')
@Controller('prices')
export class PriceOracleController {
  constructor(
    private readonly priceOracleService: PriceOracleService,
    private readonly circuitBreaker: CircuitBreakerService,
  ) {}

  @Get('circuit-status')
  getCircuitStatus() {
    return this.circuitBreaker.getAllStats();
  }

  /** Current refresh concurrency, queue depth and backpressure counters (#1619). */
  @Get('refresh-concurrency')
  getRefreshConcurrency() {
    return this.priceOracleService.getRefreshConcurrencyStats();
  }

  @Get()
  async getPrice(@Query() query: GetPriceDto) {
    return this.priceOracleService.getPrice(query.assetPair);
  }

  @Get('history')
  async getPriceHistory(
    @Query('assetPair') assetPair: string,
    @Query('hours') hours: number = 24,
  ) {
    return this.priceOracleService.getPriceHistory(assetPair, hours);
  }
}

import { Controller, Post, Param, UseGuards, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { TradeRetryService } from './services/trade-retry.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@ApiTags('trades')
@Controller('trades')
export class TradeRetryController {
  constructor(private readonly tradeRetryService: TradeRetryService) {}

  @Post(':id/retry')
  retryTrade(@Param('id') id: string) {
    return this.tradeRetryService.retryFailedTrade(id);
  }
}

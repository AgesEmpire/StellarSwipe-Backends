import {
  IsUUID,
  IsNotEmpty,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsPositive,
  Min,
  Max,
} from 'class-validator';
import { IsStellarPrecision } from '../../common/decorators/is-stellar-precision.decorator';
import { TradeSide } from '../entities/trade.entity';

export class ExecuteTradeDto {
  @IsUUID()
  @IsNotEmpty()
  userId!: string;

  @IsUUID()
  @IsNotEmpty()
  signalId!: string;

  @IsEnum(TradeSide)
  @IsNotEmpty()
  side!: TradeSide;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsPositive()
  @IsStellarPrecision()
  amount!: number;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsOptional()
  @IsPositive()
  @IsStellarPrecision()
  stopLossPrice?: number;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsOptional()
  @IsPositive()
  @IsStellarPrecision()
  takeProfitPrice?: number;

  @IsNumber({ maxDecimalPlaces: 2 })
  @IsOptional()
  @Min(0)
  @Max(100)
  slippageTolerance?: number;

  @IsString()
  @IsOptional()
  walletAddress?: string;

  /**
   * Server-issued quote expiry echoed back by the client (#1528). When
   * present it is compared against server time before any funds are
   * reserved or jobs are queued; client clocks are never trusted.
   */
  @IsString()
  @IsOptional()
  quoteExpiresAt?: string;
}

export class CloseTradeDto {
  @IsUUID()
  @IsNotEmpty()
  tradeId!: string;

  @IsUUID()
  @IsNotEmpty()
  userId!: string;

  @IsNumber({ maxDecimalPlaces: 8 })
  @IsOptional()
  @IsPositive()
  @IsStellarPrecision()
  exitPrice?: number;

  /**
   * Optimistic concurrency token. Must match the trade's current version.
   * Omitting it skips the check (backward-compatible); providing a stale
   * value returns 409 Conflict.
   */
  @IsNumber()
  @IsOptional()
  @Min(1)
  version?: number;
}

export class GetUserTradesDto {
  @IsUUID()
  @IsNotEmpty()
  userId!: string;

  @IsEnum(['pending', 'executing', 'completed', 'failed', 'cancelled', 'all'])
  @IsOptional()
  status?: string;

  @IsNumber()
  @IsOptional()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsNumber()
  @IsOptional()
  @Min(0)
  offset?: number;
}

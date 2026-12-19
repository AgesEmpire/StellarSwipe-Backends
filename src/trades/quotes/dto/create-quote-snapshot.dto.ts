import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { QuoteSide } from '../trade-quote.service';

export class CreateQuoteSnapshotDto {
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

  @IsOptional()
  @IsString()
  @MaxLength(128)
  intentId?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,8})?$/, {
    message: 'feeAmount must be a non-negative decimal string',
  })
  feeAmount?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3600)
  ttlSeconds?: number;
}

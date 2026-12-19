import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BACKFILL_SOURCE_KINDS,
  BackfillSourceKind,
  DEFAULT_BACKFILL_CONCURRENCY,
  DEFAULT_BACKFILL_MAX_PAGES_PER_RANGE,
  DEFAULT_BACKFILL_MAX_RETRIES,
  DEFAULT_BACKFILL_PAGE_SIZE,
  DEFAULT_BACKFILL_RETRY_BASE_DELAY_MS,
  MAX_BACKFILL_CONCURRENCY,
  MAX_BACKFILL_MAX_PAGES_PER_RANGE,
  MAX_BACKFILL_MAX_RETRIES,
  MAX_BACKFILL_PAGE_SIZE,
  MAX_BACKFILL_RANGES,
  MAX_BACKFILL_RETRY_BASE_DELAY_MS,
} from '../backfill.types';

export class BackfillRangeDto {
  @ApiPropertyOptional({
    description:
      'Stable range identifier used in the checkpoint key. Defaults to range-<index>.',
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,31}$/, {
    message: 'id must contain only letters, digits, dot, colon, underscore or dash',
  })
  id?: string;

  @ApiProperty({
    description:
      'Historical stream to backfill: account transactions, account effects or Soroban contract events.',
    enum: BACKFILL_SOURCE_KINDS,
  })
  @IsIn([...BACKFILL_SOURCE_KINDS])
  source!: BackfillSourceKind;

  @ApiProperty({
    description: 'Stellar account public key or contract id for the range.',
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  target!: string;

  @ApiPropertyOptional({
    description:
      'First cursor to read after when no checkpoint exists. Horizon paging token or Soroban event cursor.',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  fromCursor?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive upper cursor. Processing stops once this token has been handled.',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  toCursor?: string;

  @ApiPropertyOptional({
    description:
      'Start ledger for a new contract_events range that has no cursor or checkpoint yet.',
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4294967295)
  fromLedger?: number;

  @ApiPropertyOptional({
    description:
      'Resume from the stored checkpoint when one exists for this job and range. Defaults to true.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  resume?: boolean;
}

export class StartBackfillDto {
  @ApiPropertyOptional({
    description:
      'Job identifier reused for resumable runs. Defaults to a generated UUID.',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/, {
    message: 'jobId must contain only letters, digits, dot, colon, underscore or dash',
  })
  jobId?: string;

  @ApiPropertyOptional({
    description: 'Maximum records requested per upstream page.',
    minimum: 1,
    maximum: MAX_BACKFILL_PAGE_SIZE,
    default: DEFAULT_BACKFILL_PAGE_SIZE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_BACKFILL_PAGE_SIZE)
  pageSize?: number;

  @ApiPropertyOptional({
    description: 'Maximum number of ranges processed at the same time.',
    minimum: 1,
    maximum: MAX_BACKFILL_CONCURRENCY,
    default: DEFAULT_BACKFILL_CONCURRENCY,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_BACKFILL_CONCURRENCY)
  concurrency?: number;

  @ApiPropertyOptional({
    description: 'Maximum pages processed per range before pausing at a checkpoint.',
    minimum: 1,
    maximum: MAX_BACKFILL_MAX_PAGES_PER_RANGE,
    default: DEFAULT_BACKFILL_MAX_PAGES_PER_RANGE,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_BACKFILL_MAX_PAGES_PER_RANGE)
  maxPagesPerRange?: number;

  @ApiPropertyOptional({
    description: 'Retries after the first failed page fetch (0 disables retries).',
    minimum: 0,
    maximum: MAX_BACKFILL_MAX_RETRIES,
    default: DEFAULT_BACKFILL_MAX_RETRIES,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_BACKFILL_MAX_RETRIES)
  maxRetries?: number;

  @ApiPropertyOptional({
    description: 'Base delay for exponential backoff between retries, in milliseconds.',
    minimum: 0,
    maximum: MAX_BACKFILL_RETRY_BASE_DELAY_MS,
    default: DEFAULT_BACKFILL_RETRY_BASE_DELAY_MS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_BACKFILL_RETRY_BASE_DELAY_MS)
  retryBaseDelayMs?: number;

  @ApiProperty({
    description: 'Cursor-bounded ranges to backfill.',
    type: [BackfillRangeDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BACKFILL_RANGES)
  @ValidateNested({ each: true })
  @Type(() => BackfillRangeDto)
  ranges!: BackfillRangeDto[];
}

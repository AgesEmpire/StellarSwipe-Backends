import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches } from 'class-validator';
import { IsStellarPublicKey } from '../../../common/decorators/is-stellar-address.decorator';
import { TradeSide } from './trustline-eligibility';

export class TrustlineEligibilityQueryDto {
  @ApiProperty({
    description: 'Account that would trade',
    example: 'GCLWGQPMKXQSPF776IU33AH4PZNOOWNAWGGKVTBQMIC5IMKUNP3E6NVU',
  })
  @IsStellarPublicKey({ message: 'publicKey must be a valid Stellar public key (56-char G... address)' })
  @IsNotEmpty()
  publicKey!: string;

  @ApiProperty({ description: 'Asset code; XLM without an issuer is the native asset', example: 'USDC' })
  @IsString()
  @Matches(/^[A-Za-z0-9]{1,12}$/, { message: 'assetCode must be 1-12 alphanumeric characters' })
  assetCode!: string;

  @ApiPropertyOptional({
    description: 'Asset issuer (required for issued assets)',
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  @IsOptional()
  @IsStellarPublicKey({ message: 'assetIssuer must be a valid Stellar public key (56-char G... address)' })
  assetIssuer?: string;

  @ApiPropertyOptional({
    description: 'buy = the account receives the asset; sell = the account sends it',
    enum: ['buy', 'sell'],
  })
  @IsOptional()
  @IsIn(['buy', 'sell'])
  side?: TradeSide;

  @ApiPropertyOptional({ description: 'Proposed amount of the asset (max 7 decimals)', example: '125.5' })
  @IsOptional()
  @Matches(/^\d+(\.\d{1,7})?$/, { message: 'amount must be a decimal with at most 7 fractional digits' })
  amount?: string;
}

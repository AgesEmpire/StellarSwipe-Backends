import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsStellarPublicKey } from '../../common/decorators/validation.decorator';
import { NormalizeStellarKey } from '../../common/decorators/normalize-stellar-key.decorator';

export class AuthChallengeDto {
  @ApiPropertyOptional({ description: 'Stellar account (G...) that will sign the challenge' })
  @IsOptional()
  @NormalizeStellarKey()
  @IsStellarPublicKey()
  publicKey?: string;

  /**
   * #1613 — The Stellar network the wallet is connected to: a name
   * ("public", "mainnet", "testnet", "futurenet"), the network passphrase,
   * or the hex network ID. If it doesn't match the server's network the
   * challenge is refused.
   */
  @ApiPropertyOptional({
    description:
      'Network the wallet is connected to (name, passphrase, or hex network ID). Rejected if it differs from the server network.',
    example: 'testnet',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  network?: string;
}

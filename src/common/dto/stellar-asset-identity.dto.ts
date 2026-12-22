import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsStellarPublicKey } from '../decorators/validation.decorator';
import { SanitizeAssetCode, SanitizeString } from '../sanitizers/input.sanitizer';

/**
 * Canonical Stellar asset identity (#1602).
 *
 * A Stellar asset is only uniquely identified by the triple
 * (network, asset code, issuer): the same code issued by two issuers, or the
 * same code on two networks, is a different asset. Every API request boundary
 * that names an asset must carry all three so downstream code never has to
 * guess which asset was meant.
 */
export const STELLAR_ASSET_CODE_PATTERN = /^[A-Z0-9]{1,12}$/;

export class StellarAssetIdentityDto {
  @ApiProperty({
    description:
      'Stellar network the asset lives on (name, passphrase, or hex network ID)',
    example: 'testnet',
  })
  @IsNotEmpty({ message: 'network is required' })
  @IsString()
  @SanitizeString()
  network!: string;

  @ApiProperty({
    description: 'Asset code (1-12 uppercase alphanumeric characters)',
    example: 'USDC',
    maxLength: 12,
  })
  @IsNotEmpty({ message: 'assetCode is required' })
  @IsString()
  @MaxLength(12, { message: 'assetCode must not exceed 12 characters' })
  @Matches(STELLAR_ASSET_CODE_PATTERN, {
    message: 'assetCode must be 1-12 uppercase alphanumeric characters',
  })
  @SanitizeAssetCode()
  assetCode!: string;

  @ApiProperty({
    description: 'Stellar public key of the asset issuer',
    example: 'GAHJJJKMOKYE4RVPZEWZTKH5FVI4PA3VL7GK2LFNUBSGBV3AUCR6C24',
  })
  @IsNotEmpty({ message: 'assetIssuer is required' })
  @IsStellarPublicKey({
    message: 'assetIssuer must be a valid Stellar public key starting with G',
  })
  @SanitizeString()
  assetIssuer!: string;
}

/**
 * Stable, collision-free key for an asset identity. Two assets with the same
 * code but different issuers or networks produce different keys.
 */
export function stellarAssetIdentityKey(
  identity: Pick<StellarAssetIdentityDto, 'network' | 'assetCode' | 'assetIssuer'>,
): string {
  return `${identity.network.trim().toLowerCase()}:${identity.assetCode}:${identity.assetIssuer}`;
}

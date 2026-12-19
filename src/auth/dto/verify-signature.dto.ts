import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { SanitizeString } from '../../common/sanitizers/input.sanitizer';
import { IsStellarPublicKey } from '../../common/decorators/validation.decorator';

export class VerifySignatureDto {
  @IsNotEmpty({ message: 'publicKey is required' })
  @IsStellarPublicKey({ message: 'publicKey must be a valid Stellar public key starting with G' })
  @SanitizeString()
  publicKey!: string;

  @IsNotEmpty({ message: 'signature is required' })
  @IsString()
  @SanitizeString()
  signature!: string;

  @IsNotEmpty({ message: 'message is required' })
  @IsString()
  @SanitizeString()
  message!: string;

  /**
   * #1613 — The network the wallet signed on (name, passphrase, or hex
   * network ID). Optional. When present it must match both the server's
   * network and the network embedded in the signed challenge.
   */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  network?: string;
}

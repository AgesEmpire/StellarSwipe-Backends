
import { IsNotEmpty, IsOptional, IsString, Length } from 'class-validator';

export class VerifySignatureDto {
    @IsNotEmpty()
    @IsString()
    publicKey!: string;

    @IsNotEmpty()
    @IsString()
    signature!: string;

    @IsNotEmpty()
    @IsString()
    message!: string;

    /** Required when 2FA is enabled (or provide backupCode) */
    @IsOptional()
    @IsString()
    @Length(6, 6)
    totpCode?: string;

    @IsOptional()
    @IsString()
    @Length(10, 10)
    backupCode?: string;
}

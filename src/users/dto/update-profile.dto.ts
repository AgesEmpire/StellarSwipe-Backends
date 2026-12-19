import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';
import { SanitizeString } from '../../common/sanitizers/input.sanitizer';

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @SanitizeString()
  name?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  @SanitizeString()
  displayName?: string;

  @IsOptional()
  @IsString()
  @Length(3, 50)
  @SanitizeString()
  username?: string;

  @IsOptional()
  @IsEmail({}, { message: 'email must be a valid email address' })
  email?: string;

  @IsOptional()
  @IsString()
  @Length(1, 500)
  @SanitizeString()
  bio?: string;

  @IsOptional()
  @IsString()
  @Length(1, 500)
  @SanitizeString()
  avatarUrl?: string;
}

import {
  Controller,
  Post,
  Delete,
  Get,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { TwoFactorService } from './two-factor.service';
import { RecoveryCodeService } from './recovery-code.service';
import { Enable2faDto } from '../dto/enable-2fa.dto';
import { Verify2faDto } from '../dto/verify-2fa.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import {
  AUTH_THROTTLE,
  RateLimit,
  RateLimitTier,
} from '../../common/decorators/rate-limit.decorator';
import { RejectDuplicateJsonKeys } from '../../common/decorators/reject-duplicate-json-keys.decorator';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string };
}

@ApiTags('auth')
@Controller('auth/2fa')
@Throttle(AUTH_THROTTLE)
@RejectDuplicateJsonKeys()
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class TwoFactorController {
  constructor(
    private readonly twoFactorService: TwoFactorService,
    private readonly recoveryCodeService: RecoveryCodeService,
  ) {}

  /**
   * GET /auth/2fa/status
   * Returns whether 2FA is currently enabled for the authenticated user.
   */
  @Get('status')
  async getStatus(@Req() req: AuthenticatedRequest) {
    const enabled = await this.twoFactorService.isEnabled(req.user.id);
    return { enabled };
  }

  /**
   * POST /auth/2fa/enable
   * Generates a TOTP secret and returns the otpauth QR code URI.
   * Confirm with POST /auth/2fa/enable/confirm, which activates 2FA and returns backup codes.
   */
  @Post('enable')
  @HttpCode(HttpStatus.OK)
  async enable(@Req() req: AuthenticatedRequest) {
    const result = await this.twoFactorService.initiateEnrollment(
      req.user.id,
      req.user.email,
    );
    return {
      ...result,
      message:
        'Scan the QR code, then call POST /auth/2fa/enable/confirm with a valid TOTP code to receive backup codes.',
    };
  }

  /**
   * POST /auth/2fa/enable/confirm
   * Verifies the first TOTP code, activates 2FA and returns one-time backup codes.
   */
  @Post('enable/confirm')
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 5, window: 60 })
  async confirmEnable(
    @Req() req: AuthenticatedRequest,
    @Body() dto: Enable2faDto,
  ) {
    return this.confirmEnrollment(req, dto);
  }

  /**
   * POST /auth/2fa/disable
   * Disable 2FA. Requires the current TOTP code (or a backup code).
   */
  @Post('disable')
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 5, window: 60 })
  async disablePost(
    @Req() req: AuthenticatedRequest,
    @Body() dto: Verify2faDto,
  ) {
    return this.disable(req, dto);
  }

  /**
   * POST /auth/2fa/enroll
   * Step 1 of enrollment — generates TOTP secret and returns QR code.
   */
  @Post('enroll')
  @HttpCode(HttpStatus.OK)
  async initiateEnrollment(@Req() req: AuthenticatedRequest) {
    const { qrCodeDataUrl, manualEntryKey } =
      await this.twoFactorService.initiateEnrollment(
        req.user.id,
        req.user.email,
      );
    return {
      qrCodeDataUrl,
      manualEntryKey,
      message:
        'Scan the QR code with your authenticator app, then call POST /auth/2fa/enroll/confirm with a valid TOTP code.',
    };
  }

  /**
   * POST /auth/2fa/enroll/confirm
   * Step 2 of enrollment — verifies the first TOTP code and activates 2FA.
   * Returns one-time plaintext backup codes. User must store these securely.
   */
  @Post('enroll/confirm')
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 5, window: 60 })
  async confirmEnrollment(
    @Req() req: AuthenticatedRequest,
    @Body() dto: Enable2faDto,
  ) {
    const { backupCodes } = await this.twoFactorService.confirmEnrollment(
      req.user.id,
      dto,
    );
    return {
      message:
        '2FA enabled successfully. Store your backup codes somewhere safe — they will not be shown again.',
      backupCodes,
    };
  }

  /**
   * POST /auth/2fa/verify
   * Verify a TOTP token or backup code. Called before sensitive actions
   * (payouts, settings changes, large trades > $1000).
   */
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 5, window: 60 })
  async verify(@Req() req: AuthenticatedRequest, @Body() dto: Verify2faDto) {
    await this.twoFactorService.verify(req.user.id, dto, req.ip);
    return { verified: true };
  }

  /**
   * DELETE /auth/2fa
   * Disable 2FA. Requires a valid TOTP token or backup code.
   */
  @Delete()
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 5, window: 60 })
  async disable(@Req() req: AuthenticatedRequest, @Body() dto: Verify2faDto) {
    await this.twoFactorService.disable(req.user.id, dto, req.ip);
    return { message: '2FA has been disabled.' };
  }

  /**
   * GET /auth/2fa/backup-codes/status
   * Returns remaining recovery code count and generation timestamp.
   * Does NOT expose any hashes or plaintext codes.
   */
  @Get('backup-codes/status')
  async getRecoveryCodeStatus(@Req() req: AuthenticatedRequest) {
    return this.recoveryCodeService.getStatus(req.user.id);
  }

  /**
   * POST /auth/2fa/backup-codes/regenerate
   * Regenerate backup codes. Requires a valid TOTP code (not a backup code
   * itself, to prevent a stolen backup code from cycling all codes).
   */
  @Post('backup-codes/regenerate')
  @HttpCode(HttpStatus.OK)
  @RateLimit({ tier: RateLimitTier.AUTHENTICATED, limit: 3, window: 3600 })
  async regenerateBackupCodes(
    @Req() req: AuthenticatedRequest,
    @Body() dto: Verify2faDto,
  ) {
    const { backupCodes } = await this.twoFactorService.regenerateBackupCodes(
      req.user.id,
      dto,
      req.ip,
    );
    return {
      message: 'Backup codes regenerated. Previous codes are now invalid.',
      backupCodes,
    };
  }
}


import { BadRequestException, Controller, Post, Get, Delete, Param, Body, HttpCode, HttpStatus, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { SessionManagerService } from './session/session-manager.service';
import { AuthChallengeDto } from './dto/auth-challenge.dto';
import { VerifySignatureDto } from './dto/verify-signature.dto';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { UserProfileDto } from '../users/dto/user-profile.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';
import { UnlockAccountDto } from './dto/unlock-account.dto';
import { Audit } from '../audit-log/interceptors/audit-logging.interceptor';
import { AuditAction } from '../audit-log/entities/audit-log.entity';
import { AUTH_THROTTLE, RateLimit, RateLimitTier } from '../common/decorators/rate-limit.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from '../authorization/guards/roles.guard';
import { Roles } from '../authorization/decorators/roles.decorator';
import { Request } from 'express';
import { RejectDuplicateJsonKeys } from '../common/decorators/reject-duplicate-json-keys.decorator';

/**
 * Minimum time (ms) a public password-recovery request is held before responding.
 * This keeps observable latency roughly constant regardless of whether the
 * supplied identifier maps to an existing account, preventing timing-based
 * account enumeration.
 */
const RECOVERY_MIN_RESPONSE_MS = 500;

/**
 * Uniform public response for password-recovery requests. It never reveals
 * whether the account exists or whether internal delivery succeeded.
 */
const RECOVERY_ACK = {
    message: 'If an account with that identifier exists, a recovery message has been sent.',
};

@ApiTags('auth')
@RejectDuplicateJsonKeys()
@Controller('auth')
@Throttle(AUTH_THROTTLE)
export class AuthController {
    constructor(
        private readonly authService: AuthService,
        private readonly sessionManager: SessionManagerService,
    ) { }

    @Post('register')
    @HttpCode(HttpStatus.CREATED)
    @ApiOperation({ summary: 'Register a new user' })
    @ApiResponse({ status: 201, description: 'User successfully registered', type: UserProfileDto })
    @ApiResponse({ status: 400, description: 'Bad Request' })
    @ApiResponse({ status: 409, description: 'Email or username is already in use' })
    @ApiResponse({ status: 429, description: 'Too many registration attempts — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 5, window: 60, keyBy: ['email'], accountLimit: 3, accountWindow: 300 })
    async register(@Body() dto: RegisterDto): Promise<UserProfileDto> {
        return this.authService.register(dto);
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Log in with email and password' })
    @ApiResponse({ status: 200, description: 'Signed JWT access token and refresh token issued' })
    @ApiResponse({ status: 401, description: 'Invalid email or password' })
    @ApiResponse({ status: 429, description: 'Too many attempts — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 10, window: 60, keyBy: ['email'], accountLimit: 10, accountWindow: 900 })
    async login(@Body() dto: LoginDto, @Req() req: Request) {
        return this.authService.login(dto, req);
    }

    @Post('forgot-password')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Request password reset link' })
    @ApiResponse({ status: 200, description: 'Reset link sent if user exists' })
    @ApiResponse({ status: 429, description: 'Too many requests — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 5, window: 60, keyBy: ['email'], accountLimit: 3, accountWindow: 3600 })
    async forgotPassword(@Body() dto: ForgotPasswordDto) {
        const startedAt = Date.now();
        try {
            // Internal delivery outcome is recorded by the service; the result
            // is intentionally discarded so it cannot leak account existence.
            await this.authService.forgotPassword(dto);
        } catch {
            // Swallow delivery/account errors: public response must be uniform.
        }
        await this.holdForUniformTiming(startedAt);
        return RECOVERY_ACK;
    }

    @Post('reset-password')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Reset password using token' })
    @ApiResponse({ status: 200, description: 'Password successfully reset' })
    @ApiResponse({ status: 401, description: 'Invalid or expired token' })
    @ApiResponse({ status: 429, description: 'Too many attempts — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 5, window: 60, keyBy: ['token'], accountLimit: 5, accountWindow: 300 })
    async resetPassword(@Body() dto: ResetPasswordDto) {
        return this.authService.resetPassword(dto);
    }

    @Post('challenge')
    @HttpCode(HttpStatus.OK)
    @ApiResponse({ status: 429, description: 'Too many requests — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 5, window: 60, keyBy: ['publicKey'], accountLimit: 5, accountWindow: 60 })
    @ApiOperation({ summary: 'Issue a single-use wallet sign-in challenge bound to the server\'s Stellar network' })
    @ApiResponse({ status: 200, description: 'Challenge issued; sign `message` with the wallet and submit it to /auth/verify before `expiresAt`' })
    @ApiResponse({ status: 400, description: 'Missing publicKey, or `network` names a different Stellar network than the server' })
    async getChallenge(@Body() dto: AuthChallengeDto) {
        if (!dto.publicKey) {
            throw new BadRequestException('publicKey is required');
        }
        return this.authService.generateChallenge(dto.publicKey, dto.network);
    }

    @Post('verify')
    @Audit({ action: AuditAction.LOGIN, resource: 'auth' })
    @HttpCode(HttpStatus.OK)
    @ApiResponse({ status: 429, description: 'Too many requests — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 10, window: 60, keyBy: ['publicKey'], accountLimit: 10, accountWindow: 900 })
    async verify(@Body() dto: VerifySignatureDto, @Req() req: Request) {
        return this.authService.verifySignature(dto, req);
    }

    @Post('unlock')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin')
    @ApiBearerAuth()
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Unlock an account locked out after repeated failed login attempts (admin only)' })
    @ApiResponse({ status: 200, description: 'Account unlocked' })
    @ApiResponse({ status: 403, description: 'Administrative privileges required' })
    async unlock(@Body() dto: UnlockAccountDto) {
        return this.authService.unlockAccount(dto.publicKey);
    }

    @Post('refresh')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Rotate a refresh token and issue a new access/refresh token pair' })
    @ApiResponse({ status: 200, description: 'New token pair issued; the presented refresh token is now invalid' })
    @ApiResponse({ status: 401, description: 'Invalid, expired, revoked, or already-rotated refresh token' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 10, window: 60 })
    async refresh(@Body('refreshToken') refreshToken: string, @Req() req: Request) {
        return this.sessionManager.rotateRefreshToken(refreshToken, req);
    }

    @Post('logout')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Revoke the current session' })
    @ApiResponse({ status: 200, description: 'Session revoked' })
    async logout(@Req() req: Request) {
        const sessionId: string | undefined = (req as any).user?.sessionId;
        if (sessionId) await this.sessionManager.deleteSession(sessionId);
        return { message: 'Logged out' };
    }

    @Post('logout-all')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Revoke all sessions for the authenticated user' })
    @ApiResponse({ status: 200, description: 'All sessions revoked' })
    async logoutAll(@Req() req: Request) {
        const userId: string | undefined = (req as any).user?.id;
        if (userId) await this.sessionManager.deleteAllUserSessions(userId);
        return { message: 'All sessions revoked' };
    }

    @Get('sessions')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: 'List the authenticated user\'s active sessions' })
    @ApiResponse({ status: 200, description: 'Active sessions for the current user' })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    async listSessions(@Req() req: Request) {
        const userId: string | undefined = (req as any).user?.id;
        const currentSessionId: string | undefined = (req as any).user?.sessionId;
        const sessions = await this.sessionManager.getUserSessions(userId);
        return sessions.map((session: any) => ({
            ...session,
            current: session.id === currentSessionId,
        }));
    }

    @Delete('sessions/:id')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Revoke one of the authenticated user\'s sessions' })
    @ApiResponse({ status: 200, description: 'Session revoked' })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    @ApiResponse({ status: 404, description: 'Session not found for the current user' })
    async revokeSession(@Param('id') id: string, @Req() req: Request) {
        const userId: string | undefined = (req as any).user?.id;
        return this.sessionManager.revokeUserSession(userId, id);
    }

    @Delete('sessions')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Revoke all of the authenticated user\'s sessions except the current one' })
    @ApiResponse({ status: 200, description: 'Other sessions revoked' })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    async revokeOtherSessions(@Req() req: Request) {
        const userId: string | undefined = (req as any).user?.id;
        const currentSessionId: string | undefined = (req as any).user?.sessionId;
        return this.sessionManager.revokeOtherUserSessions(userId, currentSessionId);
    }

    @Post('mfa/recovery-codes/regenerate')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @Audit({ action: AuditAction.MFA_RECOVERY_CODES_REGENERATED, resource: 'auth' })
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Regenerate MFA recovery codes, invalidating the previous set' })
    @ApiResponse({ status: 200, description: 'New recovery codes issued; previous codes are no longer valid. Codes are shown only once.' })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    @ApiResponse({ status: 429, description: 'Too many requests — see Retry-After header' })
    @RateLimit({ tier: RateLimitTier.AUTH, limit: 5, window: 60 })
    async regenerateRecoveryCodes(@Req() req: Request) {
        const userId: string | undefined = (req as any).user?.id;
        return this.authService.regenerateRecoveryCodes(userId);
    }

    /**
     * Holds a password-recovery response until RECOVERY_MIN_RESPONSE_MS has
     * elapsed since `startedAt`, so latency does not reveal whether the
     * account exists.
     */
    private async holdForUniformTiming(startedAt: number): Promise<void> {
        const remaining = RECOVERY_MIN_RESPONSE_MS - (Date.now() - startedAt);
        if (remaining > 0) {
            await new Promise((resolve) => setTimeout(resolve, remaining));
        }
    }
}

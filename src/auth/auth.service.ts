import {
  Injectable,
  Logger,
  Inject,
  Optional,
  BadRequestException,
  UnauthorizedException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { Keypair } from '@stellar/stellar-sdk';
import { VerifySignatureDto } from './dto/verify-signature.dto';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto, ResetPasswordDto } from './dto/password-reset.dto';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import { UsersService } from '../users/users.service';
import { AuthAuditService } from './auth-audit.service';
import { AuditAction, AuditStatus } from '../audit-log/entities/audit-log.entity';
import { SessionManagerService } from './session/session-manager.service';
import { SessionFingerprintService } from './session/session-fingerprint.service';
import { EmailService } from '../email/email.service';
import { PasswordHasherService } from './password/password-hasher.service';
import { User } from '../users/entities/user.entity';
import { TwoFactorService } from './two-factor/two-factor.service';
import { RefreshTokenService } from './refresh-token/refresh-token.service';
import { UserProfileDto } from '../users/dto/user-profile.dto';
import { Request } from 'express';
import { randomBytes } from 'crypto';
import {
  IssuedWalletChallenge,
  WalletChallengeRejectedError,
  WalletChallengeService,
} from './wallet-challenge/wallet-challenge.service';

@Injectable()
export class AuthService {
  // Approximate P50 latency of a real forgotPassword lookup + email dispatch.
  // Non-existent-user requests are padded up to this floor so response timing
  // cannot be used to enumerate registered emails.
  private static readonly FORGOT_PASSWORD_RESPONSE_FLOOR_MS = 150;

  // Account lockout thresholds for failed challenge/verify attempts.
  private static readonly MAX_FAILED_ATTEMPTS = 5;
  private static readonly FAILED_ATTEMPTS_WINDOW_MS = 15 * 60 * 1000;
  private static readonly LOCKOUT_DURATION_MS = 30 * 60 * 1000;

  // Refresh token rotation settings (#1654).
  private static readonly REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
  private static readonly REFRESH_TOKEN_CACHE_PREFIX = 'auth:refresh:';

  // Email verification tokens (#1721). The distinct `type` and `aud` claims
  // stop these JWTs being accepted as access or refresh tokens.
  private static readonly EMAIL_VERIFICATION_TTL_SECONDS = 24 * 60 * 60;
  private static readonly EMAIL_VERIFICATION_TYPE = 'email-verification';
  private static readonly EMAIL_VERIFICATION_AUDIENCE = 'email-verification';

  // Password reset tokens are single-use and expire after 15 minutes (#1722).
  private static readonly PASSWORD_RESET_TTL_MS = 15 * 60 * 1000;
  private static readonly PASSWORD_RESET_CACHE_PREFIX = 'pwd_reset:';
  private static readonly FORGOT_PASSWORD_MESSAGE =
    'If this email is registered, you will receive a reset link.';

  private readonly logger = new Logger(AuthService.name);
  private readonly passwordHasher: PasswordHasherService;

  constructor(
    private jwtService: JwtService,
    private usersService: UsersService,
    private authAuditService: AuthAuditService,
    private sessionManager: SessionManagerService,
    private sessionFingerprintService: SessionFingerprintService,
    private emailService: EmailService,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    private walletChallenges: WalletChallengeService,
    @Optional() passwordHasher?: PasswordHasherService,
    @Optional() private twoFactorService?: TwoFactorService,
    @Optional() private refreshTokenService?: RefreshTokenService,
  ) {
    this.passwordHasher = passwordHasher ?? new PasswordHasherService();
  }

  /**
   * Issues a wallet sign-in challenge bound to this server's Stellar network
   * (#1613) and persisted with an expiry (#1614). `network`, when supplied by
   * the client, must name the server's network or the request is rejected.
   */
  async generateChallenge(
    publicKey: string,
    network?: string,
  ): Promise<IssuedWalletChallenge> {
    return this.walletChallenges.issue(publicKey, network);
  }

  async verifySignature(
    dto: VerifySignatureDto,
    req?: Request,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const { publicKey, signature, message, network } = dto;

    // 0. Reject outright if the account is currently locked out
    if (await this.isAccountLocked(publicKey)) {
      if (req) await this.authAuditService.logLoginFailed(req, 'Account locked');
      throw new ForbiddenException(
        'Account temporarily locked due to too many failed attempts. Please try again later.',
      );
    }

    // 1. The signed text must name this account and this server's network,
    // and agree with the network the client says it is on. This rejects
    // challenges signed for another network before any state is touched.
    try {
      this.walletChallenges.assertBound(publicKey, message, network);
    } catch (error) {
      throw await this.rejectVerification(publicKey, error, req);
    }

    // 2. Verify the signature before redeeming, so an unsigned request can't
    // burn someone else's challenge.
    let isValid = false;
    try {
      isValid = Keypair.fromPublicKey(publicKey).verify(
        Buffer.from(message),
        Buffer.from(signature, 'base64'),
      );
    } catch {
      isValid = false;
    }
    if (!isValid) {
      if (req) await this.authAuditService.logLoginFailed(req, 'Invalid signature');
      await this.recordFailedAttempt(publicKey);
      throw new UnauthorizedException('Signature verification failed');
    }

    // 2b. Require a valid TOTP/backup code when 2FA is enabled. Done before the
    // challenge is consumed so the client can retry with the code.
    const user = await this.usersService.findOrCreateByWalletAddress(publicKey);
    await this.assertSecondFactor(user.id, dto, req);

    // 3. Atomically mark the challenge used. Expiry is enforced here, and only
    // one concurrent verification can succeed (prevents replay).
    try {
      await this.walletChallenges.consume(publicKey, message);
    } catch (error) {
      throw await this.rejectVerification(publicKey, error, req);
    }

    // Successful verification: clear any accumulated failed-attempt count
    await this.resetFailedAttempts(publicKey);

    // 4b. Derive an approximate location from the request IP when the user has
    // not set a manual location yet (#1759).
    await this.applyIpLocationFallback(user, req);

    // 5. Issue secure token pair with session tracking
    const tokens = await this.sessionManager.issueTokens(user.id, publicKey, {
      ip: req?.ip,
      userAgent: req?.headers?.['user-agent'],
      email: user.email,
    });

    if (req) await this.authAuditService.logLogin(user.id, req);

    // 6. Fingerprint this login (IP + user-agent + accept-language) and
    // flag/log if it doesn't match the user's recent login history.
    await this.sessionFingerprintService.checkAndRecord(user.id, {
      ipAddress: req?.ip,
      userAgent: req?.headers?.['user-agent'] as string | undefined,
      acceptLanguage: req?.headers?.['accept-language'] as string | undefined,
    });

    return tokens;
  }

  /**
   * Creates an email/password account. A duplicate email is rejected with a
   * 409 by the users service; the password is only ever stored hashed.
   *
   * When a valid `ref` code is supplied, the new account is recorded as a
   * referral of the code's owner (#1757).
   */
  async register(dto: RegisterDto, ref?: string): Promise<UserProfileDto> {
    const user = await this.usersService.createUser({
      email: dto.email,
      displayName: dto.name,
      username: dto.username ?? `user_${randomBytes(8).toString('hex')}`,
      passwordHash: await this.passwordHasher.hash(dto.password),
      referralCode: await this.generateUniqueReferralCode(),
    });

    if (ref) {
      await this.recordReferral(ref, user);
    }

    try {
      await this.emailService.sendEmail({
        to: dto.email,
        subject: 'Welcome to StellarSwipe',
        template: 'welcome',
        variables: {
          name: dto.name,
          link: 'https://stellarswipe.com/dashboard',
        },
      });
    } catch (error) {
      // A mail failure must not fail an account that already exists.
      this.logger.warn(
        `Failed to send welcome email: ${(error as Error).message}`,
      );
    }

    await this.sendVerificationEmail(user.id, dto.email, dto.name);

    return UserProfileDto.from(user);
  }

  /**
   * Emails a signed, short-lived link that confirms ownership of the address.
   * Delivery failures are logged, not thrown, so the account is still created.
   */
  private async sendVerificationEmail(
    userId: string,
    email: string,
    name: string,
  ): Promise<void> {
    try {
      const token = await this.jwtService.signAsync(
        { sub: userId, type: AuthService.EMAIL_VERIFICATION_TYPE },
        {
          expiresIn: AuthService.EMAIL_VERIFICATION_TTL_SECONDS,
          audience: AuthService.EMAIL_VERIFICATION_AUDIENCE,
        },
      );
      const baseUrl = process.env.APP_URL ?? 'https://stellarswipe.io';

      await this.emailService.sendEmail({
        to: email,
        subject: 'Verify your StellarSwipe email',
        template: 'verify-email',
        variables: {
          name,
          link: `${baseUrl}/auth/verify-email?token=${encodeURIComponent(token)}`,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to send verification email: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Confirms a user's email address from the token emailed at registration.
   * Expired, malformed, or mis-scoped tokens are rejected with a 400. Repeat
   * use on an already verified account succeeds.
   */
  async verifyEmail(token: string): Promise<{ message: string }> {
    let payload: JwtPayload & { type?: string };
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload & { type?: string }>(
        token,
        { audience: AuthService.EMAIL_VERIFICATION_AUDIENCE },
      );
    } catch (error) {
      if ((error as Error).name === 'TokenExpiredError') {
        throw new BadRequestException('Verification link has expired');
      }
      throw new BadRequestException('Invalid verification token');
    }

    if (payload.type !== AuthService.EMAIL_VERIFICATION_TYPE || !payload.sub) {
      throw new BadRequestException('Invalid verification token');
    }

    const user = await this.usersService.findById(payload.sub).catch((error) => {
      if (error instanceof NotFoundException) return null;
      throw error;
    });
    if (!user) {
      throw new BadRequestException('Invalid verification token');
    }

    if (user.emailVerified) {
      return { message: 'Email already verified' };
    }

    await this.usersService.markEmailVerified(user.id);
    return { message: 'Email verified successfully' };
  }

  /**
   * Generates a referral code that is not already taken by another user.
   * Retries a bounded number of times before giving up.
   */
  private async generateUniqueReferralCode(): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = randomBytes(6).toString('hex').toUpperCase();
      const existing = await (this.usersService as any).findByReferralCode?.(code);
      if (!existing) {
        return code;
      }
    }
    // Fall back to a longer code to make collisions vanishingly unlikely.
    return randomBytes(12).toString('hex').toUpperCase();
  }

  /**
   * Records a referral row when `ref` matches an existing user's referral
   * code. Invalid codes are ignored so registration still succeeds.
   */
  private async recordReferral(ref: string, referredUser: User): Promise<void> {
    const referrer = await (this.usersService as any).findByReferralCode?.(ref);
    if (!referrer || referrer.id === referredUser.id) {
      return;
    }

    try {
      await (this.usersService as any).createReferral?.({
        referrerId: referrer.id,
        referredUserId: referredUser.id,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to record referral for code ${ref}: ${(error as Error).message}`,
      );
    }
  }

  /** Exchanges an email/password pair for a signed JWT and refresh token. */
  async login(
    dto: LoginDto,
    req?: Request,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    let user: User;
    try {
      user = await this.validatePassword(dto.email, dto.password);
    } catch (error) {
      if (req && error instanceof UnauthorizedException) {
        await this.authAuditService.logLoginFailed(req, 'Invalid credentials');
      }
      throw error;
    }

    await this.assertSecondFactor(user.id, dto, req);

    // Derive an approximate location from the request IP when the user has not
    // set a manual location yet (#1759).
    await this.applyIpLocationFallback(user, req);

    const tokens = await this.sessionManager.issueTokens(
      user.id,
      user.walletAddress || user.id,
      {
        ip: req?.ip,
        userAgent: req?.headers?.['user-agent'],
        method: 'password',
        email: user.email,
      },
    );

    if (req) await this.authAuditService.logLogin(user.id, req);

    await this.sessionFingerprintService.checkAndRecord(user.id, {
      ipAddress: req?.ip,
      userAgent: req?.headers?.['user-agent'] as string | undefined,
      acceptLanguage: req?.headers?.['accept-language'] as string | undefined,
    });

    return tokens;
  }

  /**
   * Issues a token pair for a user authenticated by an external OAuth provider
   * (e.g. Google). 2FA, when enabled, must still be completed separately.
   */
  async loginWithOAuth(
    user: User,
    provider: string,
    req?: Request,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const tokens = await this.sessionManager.issueTokens(
      user.id,
      user.walletAddress || user.id,
      {
        ip: req?.ip,
        userAgent: req?.headers?.['user-agent'],
        method: provider,
        email: user.email,
      },
    );
    if (req) await this.authAuditService.logLogin(user.id, req);
    return tokens;
  }

  /**
   * Resolves an approximate location from the request IP and stores it on the
   * user with `locationSource: 'ip'`. Skipped when the user already has a
   * manual location, so manual updates always take precedence (#1759).
   */
  private async applyIpLocationFallback(
    user: User,
    req?: Request,
  ): Promise<void> {
    if (!req?.ip) return;
    if (user.locationSource === 'manual') return;

    try {
      const location = await this.resolveIpLocation(req.ip);
      if (!location) return;

      await this.usersService.updateLocation(user.id, {
        ...location,
        locationSource: 'ip',
      });
    } catch (error) {
      // Geolocation is best-effort; never block a login on lookup failure.
      this.logger.warn(
        `IP geolocation fallback failed for user ${user.id}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Performs the IP -> approximate location lookup. Uses the configured
   * geolocation provider when available and returns null when the IP cannot
   * be resolved (e.g. private/loopback addresses).
   */
  private async resolveIpLocation(
    ip: string,
  ): Promise<{ latitude: number; longitude: number; country?: string; city?: string } | null> {
    const normalized = ip.replace(/^::ffff:/, '');
    if (
      normalized === '127.0.0.1' ||
      normalized === '::1' ||
      normalized.startsWith('10.') ||
      normalized.startsWith('192.168.') ||
      normalized.startsWith('172.16.')
    ) {
      return null;
    }

    const endpoint = process.env.IP_GEOLOCATION_ENDPOINT;
    if (!endpoint) return null;

    const response = await fetch(`${endpoint}${encodeURIComponent(normalized)}`);
    if (!response.ok) return null;

    const data = (await response.json()) as {
      latitude?: number;
      longitude?: number;
      country?: string;
      city?: string;
    };

    if (typeof data.latitude !== 'number' || typeof data.longitude !== 'number') {
      return null;
    }

    return {
      latitude: data.latitude,
      longitude: data.longitude,
      country: data.country,
      city: data.city,
    };
  }

  /**
   * Updates the user's location from a manual input, overriding any
   * IP-derived location and marking the source as `manual` (#1759).
   */
  async updateManualLocation(
    userId: string,
    location: { latitude: number; longitude: number; country?: string; city?: string },
  ): Promise<void> {
    await this.usersService.updateLocation(userId, {
      ...location,
      locationSource: 'manual',
    });
  }

  /**
   * Returns the location to use for discovery filtering: the manual location
   * when set, otherwise the IP-derived fallback (#1759).
   */
  async getDiscoveryLocation(
    userId: string,
  ): Promise<{ latitude: number; longitude: number; locationSource: 'manual' | 'ip' } | null> {
    const user = await this.usersService.findById(userId);
    if (!user || user.latitude == null || user.longitude == null) return null;

    return {
      latitude: user.latitude,
      longitude: user.longitude,
      locationSource: user.locationSource === 'manual' ? 'manual' : 'ip',
    };
  }

  /**
   * Throws unless the user either has no 2FA or supplied a valid TOTP/backup code.
   */
  private async assertSecondFactor(
    userId: string,
    codes: { totpCode?: string; backupCode?: string },
    req?: Request,
  ): Promise<void> {
    if (!this.twoFactorService || !(await this.twoFactorService.isEnabled(userId))) {
      return;
    }
    if (!codes.totpCode && !codes.backupCode) {
      throw new UnauthorizedException({
        message: 'Two-factor authentication code required',
        twoFactorRequired: true,
      });
    }
    try {
      await this.twoFactorService.verify(userId, {
        token: codes.totpCode,
        backupCode: codes.backupCode,
      });
    } catch (error) {
      if (req) await this.authAuditService.logLoginFailed(req, 'Invalid 2FA code');
      throw error;
    }
  }

  /**
   * Exchanges a valid refresh token for a fresh access/refresh token pair.
   * The presented refresh token is invalidated on use (rotation) so it cannot
   * be replayed; a reused token is rejected.
   */
  async refresh(
    refreshToken: string,
    req?: Request,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (payload?.type !== 'refresh' || !payload.sub) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const cacheKey = `${AuthService.REFRESH_TOKEN_CACHE_PREFIX}${refreshToken}`;
    const stored = await this.cacheManager.get<{ userId: string }>(cacheKey);
    if (!stored) {
      // Token was already rotated/revoked or never issued by this server.
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    // Invalidate the presented token before issuing a new pair (rotation).
    await this.cacheManager.del(cacheKey);

    const user = await this.usersService.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('User no longer exists');
    }

    const tokens = await this.sessionManager.issueTokens(
      user.id,
      user.walletAddress || user.id,
      {
        ip: req?.ip,
        userAgent: req?.headers?.['user-agent'],
        method: 'refresh',
        email: user.email,
      },
    );

    // Track the newly issued refresh token so it can be rotated/revoked later.
    await this.cacheManager.set(
      `${AuthService.REFRESH_TOKEN_CACHE_PREFIX}${tokens.refreshToken}`,
      { userId: user.id },
      AuthService.REFRESH_TOKEN_TTL_SECONDS * 1000,
    );

    return tokens;
  }

  /**
   * Registers a freshly issued refresh token so it can be validated and
   * rotated by {@link refresh}. Called after login/verifySignature issuance.
   */
  async trackRefreshToken(refreshToken: string, userId: string): Promise<void> {
    await this.cacheManager.set(
      `${AuthService.REFRESH_TOKEN_CACHE_PREFIX}${refreshToken}`,
      { userId },
      AuthService.REFRESH_TOKEN_TTL_SECONDS * 1000,
    );
  }

  /**
   * Verifies an email/password pair. On success, a hash produced with a lower
   * cost than the configured PASSWORD_HASH_ROUNDS is transparently upgraded;
   * the upgrade is compare-and-set so it never clobbers a concurrent reset.
   * Unknown emails and wrong passwords raise the same error.
   */
  async validatePassword(email: string, password: string): Promise<User> {
    const user = await this.usersService.findByEmailWithPassword(email);
    if (!user || user.isActive === false) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const { valid } = await this.passwordHasher.verifyAndUpgrade(
      password,
      user.password,
      (previousHash, upgradedHash) =>
        this.usersService.updatePasswordIfUnchanged(
          user.id,
          previousHash,
          upgradedHash,
        ),
    );

    if (!valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    delete user.password;
    return user;
  }

  /**
   * Links an external OAuth identity (provider + provider account id) to a
   * user account, rejecting attempts to attach an identity that already
   * belongs to a different account.
   */
  async linkOAuthAccount(
    userId: string,
    provider: string,
    providerAccountId: string,
    req?: Request,
  ): Promise<{ linked: boolean }> {
    if (!userId || !provider || !providerAccountId) {
      throw new UnauthorizedException('Invalid OAuth link request');
    }

    const usersService = this.usersService as any;
    const existingOwner = await usersService.findByOAuthIdentity?.(
      provider,
      providerAccountId,
    );

    if (existingOwner && existingOwner.id !== userId) {
      if (req)
        await this.authAuditService.logLoginFailed(
          req,
          `OAuth link conflict: ${provider} identity already linked to another account`,
        );
      throw new ConflictException(
        'This external account is already linked to another user',
      );
    }

    if (existingOwner && existingOwner.id === userId) {
      return { linked: false };
    }

    const linked = await usersService.linkOAuthIdentity(
      userId,
      provider,
      providerAccountId,
    );

    if (linked && req) {
      await this.authAuditService.logLogin(userId, req);
    }

    return { linked };
  }

  /**
   * Starts a password reset. A single-use token is cached for 15 minutes and
   * mailed to the account. Unknown emails return the same message without
   * sending anything; the controller also normalises timing and errors.
   */
  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    const response = { message: AuthService.FORGOT_PASSWORD_MESSAGE };

    let user: User;
    try {
      user = await this.usersService.findByEmail(dto.email);
    } catch (error) {
      if (error instanceof NotFoundException) return response;
      throw error;
    }

    const token = randomBytes(32).toString('hex');
    await this.cacheManager.set(
      `${AuthService.PASSWORD_RESET_CACHE_PREFIX}${token}`,
      user.id,
      AuthService.PASSWORD_RESET_TTL_MS,
    );

    const appUrl = process.env.APP_URL ?? 'https://stellarswipe.com';
    try {
      await this.emailService.sendEmail({
        to: dto.email,
        subject: 'Password Reset Request',
        template: 'password-reset',
        variables: {
          name: user.displayName ?? user.username,
          link: `${appUrl}/reset-password?token=${token}`,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to send password reset email: ${(error as Error).message}`,
      );
    }

    return response;
  }

  /**
   * Sets a new password using a reset token from {@link forgotPassword}.
   * The token is consumed on success, and every session and refresh token for
   * the user is revoked so existing logins stop working.
   */
  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const key = `${AuthService.PASSWORD_RESET_CACHE_PREFIX}${dto.token}`;
    const userId = await this.cacheManager.get<string>(key);
    if (!userId) {
      throw new UnauthorizedException('Invalid or expired reset token');
    }

    await this.usersService.updatePassword(
      userId,
      await this.passwordHasher.hash(dto.newPassword),
    );

    // Revoke before deleting the token: if revocation fails, the token stays
    // usable so the user can retry, and the password update is idempotent.
    await this.sessionManager.deleteAllUserSessions(userId);
    this.refreshTokenService?.revokeAllForUser(userId);
    await this.cacheManager.del(key);

    this.logger.log(`Password reset completed for user ${userId}`);
    return { message: 'Password successfully reset. Please log in again.' };
  }
}

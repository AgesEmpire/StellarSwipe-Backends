import {
  Injectable,
  Logger,
  Inject,
  Optional,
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

    return UserProfileDto.from(user);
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
   * Starts a password reset. A reset token is stored in cache for one hour
   * and emailed only when the account exists. The response is uniform and
   * padded to a minimum duration so timing cannot reveal account existence.
   */
  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
    const { email } = dto;
    const startedAt = Date.now();

    let user: User | null = null;
    try {
      user = await this.usersService.findByEmail(email);
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error;
      }
    }

    if (user) {
      const token = randomBytes(32).toString('hex');
      await this.cacheManager.set(`pwd_reset:${token}`, user.id, 3600000);
      await this.emailService.sendEmail({
        to: email,
        subject: 'Password Reset Request',
        template: 'password-reset',
        variables: {
          name: user.displayName || user.username,
          link: `https://stellarswipe.com/reset-password?token=${token}`,
        },
      });
    }

    await this.padToMinimumDuration(
      startedAt,
      AuthService.FORGOT_PASSWORD_RESPONSE_FLOOR_MS,
    );

    return { message: 'If this email is registered, you will receive a reset link.' };
  }

  private async padToMinimumDuration(startedAt: number, floorMs: number): Promise<void> {
    const remaining = floorMs - (Date.now() - startedAt);
    if (remaining > 0) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const { token, newPassword } = dto;

    const userId = await this.cacheManager.get<string>(`pwd_reset:${token}`);
    if (!userId) {
      throw new UnauthorizedException('Invalid or expired reset token');
    }

    const hashedPassword = await this.passwordHasher.hash(newPassword);
    await this.usersService.updatePassword(userId, hashedPassword);
    await this.cacheManager.del(`pwd_reset:${token}`);

    return { message: 'Password has been successfully reset' };
  }

  async unlockAccount(publicKey: string): Promise<{ message: string }> {
    await this.cacheManager.del(`auth_lockout:${publicKey}`);
    await this.cacheManager.del(`auth_failed_attempts:${publicKey}`);

    await this.authAuditService
      .logAuthEvent?.({
        action: AuditAction.ACCOUNT_UNLOCKED,
        endpoint: '/auth/unlock',
        method: 'POST',
        status: AuditStatus.SUCCESS,
        metadata: { publicKey },
      })
      .catch(() => undefined);

    return { message: 'Account unlocked' };
  }

  /**
   * Audits and counts a challenge rejection and returns the client-facing
   * error. Specific reasons go to the audit log only; clients get one of two
   * generic messages.
   */
  private async rejectVerification(
    publicKey: string,
    error: unknown,
    req?: Request,
  ): Promise<Error> {
    if (!(error instanceof WalletChallengeRejectedError)) return error as Error;

    if (req)
      await this.authAuditService.logLoginFailed(
        req,
        `Challenge rejected: ${error.reason}`,
      );
    await this.recordFailedAttempt(publicKey);

    if (error.reason === 'network_mismatch') {
      return new UnauthorizedException(
        'Challenge was not issued for this Stellar network. Request a new challenge on the correct network.',
      );
    }
    return new UnauthorizedException(
      'Challenge expired, already used, or not found. Please request a new challenge.',
    );
  }

  private async isAccountLocked(publicKey: string): Promise<boolean> {
    const locked = await this.cacheManager.get<boolean>(
      `auth_lockout:${publicKey}`,
    );
    return locked === true;
  }

  private async recordFailedAttempt(publicKey: string): Promise<void> {
    const key = `auth_failed_attempts:${publicKey}`;
    const attempts = (await this.cacheManager.get<number>(key)) ?? 0;
    const next = attempts + 1;

    await this.cacheManager.set(
      key,
      next,
      AuthService.FAILED_ATTEMPTS_WINDOW_MS,
    );

    if (next >= AuthService.MAX_FAILED_ATTEMPTS) {
      await this.cacheManager.set(
        `auth_lockout:${publicKey}`,
        true,
        AuthService.LOCKOUT_DURATION_MS,
      );
    }
  }

  private async resetFailedAttempts(publicKey: string): Promise<void> {
    await this.cacheManager.del(`auth_failed_attempts:${publicKey}`);
  }
}

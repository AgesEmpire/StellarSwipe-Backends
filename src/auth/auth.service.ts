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
   */
  async register(dto: RegisterDto): Promise<UserProfileDto> {
    const user = await this.usersService.createUser({
      email: dto.email,
      displayName: dto.name,
      username: dto.username ?? `user_${randomBytes(8).toString('hex')}`,
      passwordHash: await this.passwordHasher.hash(dto.password),
    });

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
   * user account. Before any mutation we validate ownership so that a single
   * external identity can never be attached to more than one user:
   *
   *  - If the identity is already linked to a *different* user, the link is
   *    rejected with a ConflictException and no account state is mutated.
   *  - If the identity is already linked to the *same* user, the call is a
   *    no-op (idempotent) and no duplicate link is created.
   *  - Otherwise the link is created and the successful link is audited.
   *
   * The ownership check + link creation are performed atomically by the
   * users service so concurrent linking attempts cannot both succeed.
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

    // Resolve the current owner of this external identity, if any.
    const existingOwner = await this.usersService.findByOAuthIdentity(
      provider,
      providerAccountId,
    );

    if (existingOwner && existingOwner.id !== userId) {
      // Identity is owned by another account: reject without mutating state.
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
      // Already linked to this user: idempotent success, nothing to mutate.
      return { linked: false };
    }

    // Atomically create the link. The users service re-checks ownership inside
    // the transaction so a concurrent link by another user is rejected rather
    // than silently overwriting the identity.
    const linked = await this.usersService.linkOAuthIdentity(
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
   * Completes a password reset. The password change and the revocation of all
   * previously issued refresh sessions are performed together so a reset
   * account cannot remain accessible through old refresh credentials.
   *
   * The response is intentionally uniform regardless of whether any prior
   * sessions existed, so callers cannot infer session state from the result.
   */
  async resetPassword(
    dto: ResetPasswordDto,
    req?: Request,
  ): Promise<{ success: true }> {
    const user = await this.usersService.findByPasswordResetToken(dto.token);

    if (!user) {
      throw new UnauthorizedException('Invalid or expired reset token');
    }

    const passwordHash = await this.passwordHasher.hash(dto.newPassword);

    // Atomically persist the new password and revoke every active refresh
    // session for the user. If either step fails the whole operation rolls
    // back, so a reset can never leave stale sessions valid.
    await this.usersService.updatePasswordAndRevokeSessions(
      user.id,
      passwordHash,
    );

    if (req) {
      await this.authAuditService.log(
        user.id,
        AuditAction.PASSWORD_RESET,
        AuditStatus.SUCCESS,
        req,
      );
    }

    // Uniform response: never disclose whether prior sessions existed.
    return { success: true };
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

    if (req) await this.authAuditService.logLoginFailed(req, `Challenge rejected: ${error.reason}`);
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

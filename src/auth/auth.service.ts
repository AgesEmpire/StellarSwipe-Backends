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

    // 3. Atomically mark the challenge used. Expiry is enforced here, and only
    // one concurrent verification can succeed (prevents replay).
    try {
      await this.walletChallenges.consume(publicKey, message);
    } catch (error) {
      throw await this.rejectVerification(publicKey, error, req);
    }

    // Successful verification: clear any accumulated failed-attempt count
    await this.resetFailedAttempts(publicKey);

    // 4. Find or create user
    const user = await this.usersService.findOrCreateByWalletAddress(publicKey);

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

  /* … truncated 6405 chars — edit only what you need near the top … */

import { INestApplication, ConflictException, NotFoundException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
jest.mock('../../src/users/users.service', () => ({ UsersService: class UsersService {} }));
jest.mock('../../src/common/sanitizers/input.sanitizer', () => ({
  SanitizeEmail: () => () => undefined,
  SanitizeString: () => () => undefined,
}));
jest.mock('../../src/email/email.service', () => ({ EmailService: class EmailService {} }));
jest.mock('../../src/auth/auth-audit.service', () => ({ AuthAuditService: class AuthAuditService {} }));
jest.mock('../../src/auth/session/session-manager.service', () => ({ SessionManagerService: class SessionManagerService {} }));
jest.mock('../../src/auth/session/session-fingerprint.service', () => ({ SessionFingerprintService: class SessionFingerprintService {} }));
jest.mock('../../src/auth/password/password-hasher.service', () => ({ PasswordHasherService: class PasswordHasherService {} }));
jest.mock('../../src/auth/two-factor/two-factor.service', () => ({ TwoFactorService: class TwoFactorService {} }));
jest.mock('../../src/auth/wallet-challenge/wallet-challenge.service', () => ({ WalletChallengeService: class WalletChallengeService {} }));
jest.mock('../../src/auth/guards/jwt-auth.guard', () => ({ JwtAuthGuard: class JwtAuthGuard {} }));
jest.mock('../../src/authorization/guards/roles.guard', () => ({ RolesGuard: class RolesGuard {} }));
jest.mock('../../src/audit-log/interceptors/audit-logging.interceptor', () => ({ Audit: () => () => undefined }));

import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import request from 'supertest';
import { AuthController } from '../../src/auth/auth.controller';
import { AuthService } from '../../src/auth/auth.service';
import { UsersService } from '../../src/users/users.service';
import { EmailService } from '../../src/email/email.service';
import { AuthAuditService } from '../../src/auth/auth-audit.service';
import { SessionManagerService } from '../../src/auth/session/session-manager.service';
import { SessionFingerprintService } from '../../src/auth/session/session-fingerprint.service';
import { PasswordHasherService } from '../../src/auth/password/password-hasher.service';
import { TwoFactorService } from '../../src/auth/two-factor/two-factor.service';
import { WalletChallengeService } from '../../src/auth/wallet-challenge/wallet-challenge.service';

describe('Auth API (Integration)', () => {
  let app: INestApplication;

  const tokens = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    expiresIn: 3600,
  };

  const user = {
    id: 'user-1',
    email: 'user@example.com',
    username: 'testuser',
    displayName: 'Test User',
    password: 'stored-hash',
    walletAddress: 'GWALLET',
    isActive: true,
    bio: null,
    avatarUrl: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const cacheStore = new Map<string, any>();

  const cacheManager = {
    get: jest.fn(async (key: string) => cacheStore.get(key)),
    set: jest.fn(async (key: string, value: any) => {
      cacheStore.set(key, value);
    }),
    del: jest.fn(async (key: string) => {
      cacheStore.delete(key);
    }),
  };

  const usersService = {
    createUser: jest.fn(),
    findByEmail: jest.fn(),
    findByEmailWithPassword: jest.fn(),
    findById: jest.fn(),
    findOrCreateByWalletAddress: jest.fn(),
    updatePassword: jest.fn(),
    updatePasswordIfUnchanged: jest.fn(),
    updateLocation: jest.fn(),
    findByReferralCode: jest.fn().mockResolvedValue(null),
    createReferral: jest.fn(),
  };

  const emailService = { sendEmail: jest.fn().mockResolvedValue(undefined) };

  const authAuditService = {
    logLogin: jest.fn().mockResolvedValue(undefined),
    logLoginFailed: jest.fn().mockResolvedValue(undefined),
    logAuthEvent: jest.fn().mockResolvedValue(undefined),
    log: jest.fn().mockResolvedValue(undefined),
  };

  const sessionManager = {
    issueTokens: jest.fn().mockResolvedValue(tokens),
    rotateRefreshToken: jest.fn(async (token: string) => {
      if (token === 'valid-refresh-token') {
        return tokens;
      }
      throw new UnauthorizedException('Invalid or expired refresh token');
    }),
    deleteSession: jest.fn(),
    listSessions: jest.fn(),
    revokeSession: jest.fn(),
  };

  const sessionFingerprintService = {
    checkAndRecord: jest.fn().mockResolvedValue(undefined),
  };

  const passwordHasher = {
    hash: jest.fn(async (password: string) => `hashed:${password}`),
    verifyAndUpgrade: jest.fn(),
  };

  const twoFactorService = {
    isEnabled: jest.fn().mockResolvedValue(false),
    verify: jest.fn(),
  };

  const walletChallenges = {
    issue: jest.fn(),
    assertBound: jest.fn(),
    consume: jest.fn(),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthService,
        { provide: JwtService, useValue: { sign: jest.fn(), verifyAsync: jest.fn() } },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: UsersService, useValue: usersService },
        { provide: EmailService, useValue: emailService },
        { provide: AuthAuditService, useValue: authAuditService },
        { provide: SessionManagerService, useValue: sessionManager },
        { provide: SessionFingerprintService, useValue: sessionFingerprintService },
        { provide: PasswordHasherService, useValue: passwordHasher },
        { provide: TwoFactorService, useValue: twoFactorService },
        { provide: WalletChallengeService, useValue: walletChallenges },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    cacheStore.clear();
    usersService.findByReferralCode.mockResolvedValue(null);
    twoFactorService.isEnabled.mockResolvedValue(false);
    sessionManager.issueTokens.mockResolvedValue(tokens);
    passwordHasher.hash.mockImplementation(async (password: string) => `hashed:${password}`);
  });

  describe('POST /auth/register', () => {
    it('registers a new user and returns 201 with the profile', async () => {
      usersService.createUser.mockResolvedValue(user);

      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'user@example.com',
          password: 'Password123!',
          name: 'Test User',
          username: 'testuser',
        })
        .expect(201);

      expect(response.body).toEqual(
        expect.objectContaining({
          id: 'user-1',
          email: 'user@example.com',
          username: 'testuser',
          name: 'Test User',
        }),
      );
      expect(response.body).not.toHaveProperty('password');
      expect(usersService.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'user@example.com',
          passwordHash: 'hashed:Password123!',
        }),
      );
      expect(emailService.sendEmail).toHaveBeenCalled();
    });

    it('returns 400 for an invalid email and short password', async () => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: 'not-an-email', password: '123', name: 'Test User' })
        .expect(400);

      expect(usersService.createUser).not.toHaveBeenCalled();
    });

    it('returns 400 when required fields are missing', async () => {
      await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: 'user@example.com' })
        .expect(400);

      expect(usersService.createUser).not.toHaveBeenCalled();
    });

    it('returns 409 when the email or username already exists', async () => {
      usersService.createUser.mockRejectedValue(new ConflictException('Email already in use'));

      await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'dup@example.com',
          password: 'Password123!',
          name: 'Dup User',
        })
        .expect(409);

      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/login', () => {
    it('returns 200 with tokens for valid credentials', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(user);
      passwordHasher.verifyAndUpgrade.mockResolvedValue({ valid: true, upgraded: false });

      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'user@example.com', password: 'Password123!' })
        .expect(200);

      expect(response.body).toEqual(tokens);
      expect(passwordHasher.verifyAndUpgrade).toHaveBeenCalledWith(
        'Password123!',
        'stored-hash',
        expect.any(Function),
      );
      expect(sessionManager.issueTokens).toHaveBeenCalledWith(
        'user-1',
        'GWALLET',
        expect.objectContaining({ method: 'password' }),
      );
      expect(authAuditService.logLogin).toHaveBeenCalled();
    });

    it('returns 401 for a wrong password', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(user);
      passwordHasher.verifyAndUpgrade.mockResolvedValue({ valid: false, upgraded: false });

      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'user@example.com', password: 'WrongPassword1!' })
        .expect(401);

      expect(sessionManager.issueTokens).not.toHaveBeenCalled();
      expect(authAuditService.logLoginFailed).toHaveBeenCalled();
    });

    it('returns 401 for an unknown account', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'missing@example.com', password: 'Password123!' })
        .expect(401);
    });

    it('returns 400 for malformed input', async () => {
      await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: 'not-an-email' })
        .expect(400);

      expect(usersService.findByEmailWithPassword).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/refresh', () => {
    it('returns 200 with a rotated token pair', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken: 'valid-refresh-token' })
        .expect(200);

      expect(response.body).toEqual(tokens);
      expect(sessionManager.rotateRefreshToken).toHaveBeenCalledWith(
        'valid-refresh-token',
        expect.any(Object),
      );
    });

    it('returns 400 when the refresh token is missing', async () => {
      await request(app.getHttpServer()).post('/auth/refresh').send({}).expect(400);

      expect(sessionManager.rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('returns 401 for an invalid or revoked refresh token', async () => {
      await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refreshToken: 'invalid-refresh-token' })
        .expect(401);

      expect(sessionManager.rotateRefreshToken).toHaveBeenCalled();
    });
  });

  describe('POST /auth/forgot-password', () => {
    it('returns the same 200 response for existing and unknown emails', async () => {
      usersService.findByEmail
        .mockResolvedValueOnce(user)
        .mockRejectedValueOnce(new NotFoundException());

      const existing = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .send({ email: 'user@example.com' })
        .expect(200);
      const unknown = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .send({ email: 'missing@example.com' })
        .expect(200);

      expect(existing.body).toEqual(unknown.body);
      expect(existing.body.message).toMatch(/an account with that identifier/);
      expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    it('returns 400 for an invalid email', async () => {
      await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .send({ email: 'not-an-email' })
        .expect(400);
    });
  });

  describe('POST /auth/reset-password', () => {
    it('resets the password for a valid token', async () => {
      cacheStore.set('pwd_reset:valid-token', 'user-1');

      const response = await request(app.getHttpServer())
        .post('/auth/reset-password')
        .send({ token: 'valid-token', newPassword: 'NewPassword123!' })
        .expect(200);

      expect(response.body.message).toMatch(/successfully reset/);
      expect(passwordHasher.hash).toHaveBeenCalledWith('NewPassword123!');
      expect(usersService.updatePassword).toHaveBeenCalledWith(
        'user-1',
        'hashed:NewPassword123!',
      );
    });

    it('returns 401 for an invalid or expired token', async () => {
      await request(app.getHttpServer())
        .post('/auth/reset-password')
        .send({ token: 'bad-token', newPassword: 'NewPassword123!' })
        .expect(401);
    });

    it('returns 400 for short passwords', async () => {
      await request(app.getHttpServer())
        .post('/auth/reset-password')
        .send({ token: 'valid-token', newPassword: 'short' })
        .expect(400);
    });
  });

  describe('POST /auth/challenge', () => {
    it('returns a challenge for a valid public key', async () => {
      const publicKey = Keypair.random().publicKey();
      walletChallenges.issue.mockResolvedValue({
        message: 'challenge-message',
        nonce: 'nonce',
        network: 'testnet',
        networkPassphrase: 'Test SDF Network ; September 2015',
        networkId: 'network-id',
        issuedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-01-01T00:05:00.000Z',
      });

      const response = await request(app.getHttpServer())
        .post('/auth/challenge')
        .send({ publicKey })
        .expect(200);

      expect(response.body.message).toBe('challenge-message');
      expect(walletChallenges.issue).toHaveBeenCalledWith(publicKey, undefined);
    });

    it('returns 400 when publicKey is missing', async () => {
      await request(app.getHttpServer()).post('/auth/challenge').send({}).expect(400);
      expect(walletChallenges.issue).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/verify', () => {
    it('returns 401 when the signature is invalid', async () => {
      const publicKey = Keypair.random().publicKey();

      await request(app.getHttpServer())
        .post('/auth/verify')
        .send({
          publicKey,
          message: 'sign this',
          signature: Buffer.from('not-a-valid-signature').toString('base64'),
        })
        .expect(401);

      expect(walletChallenges.consume).not.toHaveBeenCalled();
    });

    it('returns 400 when required fields are missing', async () => {
      await request(app.getHttpServer()).post('/auth/verify').send({}).expect(400);
    });
  });

  describe('POST /auth/logout', () => {
    it('returns 200 and revokes the session when one is present', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/logout')
        .expect(200);

      expect(response.body).toEqual({ message: 'Logged out successfully' });
    });
  });
});

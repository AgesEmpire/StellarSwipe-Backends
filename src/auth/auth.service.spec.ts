jest.mock('../users/users.service', () => ({ UsersService: class UsersService {} }));
jest.mock('../email/email.service', () => ({ EmailService: class EmailService {} }));
jest.mock('./auth-audit.service', () => ({ AuthAuditService: class AuthAuditService {} }));
jest.mock('./session/session-manager.service', () => ({ SessionManagerService: class SessionManagerService {} }));
jest.mock('./session/session-fingerprint.service', () => ({ SessionFingerprintService: class SessionFingerprintService {} }));
jest.mock('./password/password-hasher.service', () => ({ PasswordHasherService: class PasswordHasherService {} }));
jest.mock('./two-factor/two-factor.service', () => ({ TwoFactorService: class TwoFactorService {} }));
jest.mock('./wallet-challenge/wallet-challenge.service', () => {
  class WalletChallengeRejectedError extends Error {
    constructor(readonly reason: string, message: string) {
      super(message);
      this.name = 'WalletChallengeRejectedError';
    }
  }
  return {
    WalletChallengeService: class WalletChallengeService {},
    WalletChallengeRejectedError,
  };
});
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Keypair } from '@stellar/stellar-sdk';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';
import { EmailService } from '../email/email.service';
import { AuthAuditService } from './auth-audit.service';
import { SessionManagerService } from './session/session-manager.service';
import { SessionFingerprintService } from './session/session-fingerprint.service';
import { PasswordHasherService } from './password/password-hasher.service';
import { TwoFactorService } from './two-factor/two-factor.service';
import {
  WalletChallengeRejectedError,
  WalletChallengeService,
} from './wallet-challenge/wallet-challenge.service';

const makeUser = (overrides: Record<string, any> = {}) => ({
  id: 'user-1',
  email: 'user@example.com',
  username: 'testuser',
  displayName: 'Test User',
  password: 'stored-hash',
  walletAddress: 'GWALLET',
  isActive: true,
  locationSource: undefined,
  latitude: null,
  longitude: null,
  bio: null,
  avatarUrl: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  ...overrides,
});

const makeRequest = (overrides: Record<string, any> = {}) =>
  ({
    ip: '127.0.0.1',
    headers: { 'user-agent': 'jest-agent', 'accept-language': 'en' },
    path: '/auth/login',
    method: 'POST',
    ...overrides,
  }) as any;

describe('AuthService', () => {
  let service: AuthService;
  let cacheStore: Map<string, any>;
  let cacheManager: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let jwtService: { sign: jest.Mock; verifyAsync: jest.Mock };
  let usersService: Record<string, jest.Mock>;
  let emailService: { sendEmail: jest.Mock };
  let authAuditService: Record<string, jest.Mock>;
  let sessionManager: { issueTokens: jest.Mock };
  let sessionFingerprintService: { checkAndRecord: jest.Mock };
  let walletChallenges: { issue: jest.Mock; assertBound: jest.Mock; consume: jest.Mock };
  let passwordHasher: { hash: jest.Mock; verifyAndUpgrade: jest.Mock };
  let twoFactorService: { isEnabled: jest.Mock; verify: jest.Mock };

  const tokens = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    expiresIn: 3600,
  };

  beforeEach(async () => {
    cacheStore = new Map();
    cacheManager = {
      get: jest.fn(async (key: string) => cacheStore.get(key)),
      set: jest.fn(async (key: string, value: any) => {
        cacheStore.set(key, value);
      }),
      del: jest.fn(async (key: string) => {
        cacheStore.delete(key);
      }),
    };

    jwtService = {
      sign: jest.fn(() => 'signed-jwt'),
      verifyAsync: jest.fn(),
    };

    usersService = {
      findByEmailWithPassword: jest.fn(),
      findByEmail: jest.fn(),
      findById: jest.fn(),
      createUser: jest.fn(),
      updatePassword: jest.fn().mockResolvedValue(undefined),
      updatePasswordIfUnchanged: jest.fn().mockResolvedValue(true),
      findOrCreateByWalletAddress: jest.fn(),
      updateLocation: jest.fn().mockResolvedValue(undefined),
      findByReferralCode: jest.fn().mockResolvedValue(null),
      createReferral: jest.fn().mockResolvedValue(undefined),
      linkOAuthIdentity: jest.fn().mockResolvedValue(true),
    };

    emailService = {
      sendEmail: jest.fn().mockResolvedValue(undefined),
    };

    authAuditService = {
      logLogin: jest.fn().mockResolvedValue(undefined),
      logLoginFailed: jest.fn().mockResolvedValue(undefined),
      logAuthEvent: jest.fn().mockResolvedValue(undefined),
      log: jest.fn().mockResolvedValue(undefined),
    };

    sessionManager = {
      issueTokens: jest.fn().mockResolvedValue(tokens),
    };

    sessionFingerprintService = {
      checkAndRecord: jest.fn().mockResolvedValue(undefined),
    };

    walletChallenges = {
      issue: jest.fn(),
      assertBound: jest.fn(),
      consume: jest.fn().mockResolvedValue(undefined),
    };

    passwordHasher = {
      hash: jest.fn(async (password: string) => `hashed:${password}`),
      verifyAndUpgrade: jest.fn().mockResolvedValue({ valid: true, upgraded: false }),
    };

    twoFactorService = {
      isEnabled: jest.fn().mockResolvedValue(false),
      verify: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: JwtService, useValue: jwtService },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: UsersService, useValue: usersService },
        { provide: EmailService, useValue: emailService },
        { provide: AuthAuditService, useValue: authAuditService },
        { provide: SessionManagerService, useValue: sessionManager },
        { provide: SessionFingerprintService, useValue: sessionFingerprintService },
        { provide: WalletChallengeService, useValue: walletChallenges },
        { provide: PasswordHasherService, useValue: passwordHasher },
        { provide: TwoFactorService, useValue: twoFactorService },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.IP_GEOLOCATION_ENDPOINT;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('generateChallenge', () => {
    it('delegates to the wallet challenge service', async () => {
      const issued = {
        message: 'challenge',
        nonce: 'n',
        network: 'testnet',
        networkPassphrase: 'passphrase',
        networkId: 'id',
        issuedAt: 'now',
        expiresAt: 'later',
      };
      walletChallenges.issue.mockResolvedValue(issued);

      await expect(service.generateChallenge('GKEY', 'testnet')).resolves.toBe(issued);
      expect(walletChallenges.issue).toHaveBeenCalledWith('GKEY', 'testnet');
    });

    it('propagates challenge issuance errors', async () => {
      walletChallenges.issue.mockRejectedValue(new Error('bad network'));

      await expect(service.generateChallenge('GKEY', 'mainnet')).rejects.toThrow('bad network');
    });
  });

  describe('validatePassword', () => {
    it('rejects an unknown email', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(null);

      await expect(service.validatePassword('missing@example.com', 'secret')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(passwordHasher.verifyAndUpgrade).not.toHaveBeenCalled();
    });

    it('rejects an inactive account', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser({ isActive: false }));

      await expect(service.validatePassword('user@example.com', 'secret')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects a wrong password', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      passwordHasher.verifyAndUpgrade.mockResolvedValue({ valid: false, upgraded: false });

      await expect(service.validatePassword('user@example.com', 'wrong')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns the user without the password hash on success', async () => {
      const user = makeUser();
      usersService.findByEmailWithPassword.mockResolvedValue(user);

      const result = await service.validatePassword('user@example.com', 'correct');

      expect(result.id).toBe(user.id);
      expect(result.password).toBeUndefined();

      // The upgrade callback must persist through compare-and-set.
      const persist = passwordHasher.verifyAndUpgrade.mock.calls[0][2];
      await persist('stored-hash', 'new-hash');
      expect(usersService.updatePasswordIfUnchanged).toHaveBeenCalledWith(
        user.id,
        'stored-hash',
        'new-hash',
      );
    });
  });

  describe('login', () => {
    it('issues tokens, audits and fingerprints a valid login', async () => {
      const user = makeUser();
      usersService.findByEmailWithPassword.mockResolvedValue(user);
      const req = makeRequest();

      const result = await service.login(
        { email: 'user@example.com', password: 'correct' } as any,
        req,
      );

      expect(result).toEqual(tokens);
      expect(sessionManager.issueTokens).toHaveBeenCalledWith(
        user.id,
        user.walletAddress,
        expect.objectContaining({ method: 'password', email: user.email }),
      );
      expect(authAuditService.logLogin).toHaveBeenCalledWith(user.id, req);
      expect(sessionFingerprintService.checkAndRecord).toHaveBeenCalledWith(
        user.id,
        expect.objectContaining({ ipAddress: '127.0.0.1' }),
      );
    });

    it('audits and rethrows invalid credentials', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      passwordHasher.verifyAndUpgrade.mockResolvedValue({ valid: false, upgraded: false });
      const req = makeRequest();

      await expect(
        service.login({ email: 'user@example.com', password: 'bad' } as any, req),
      ).rejects.toThrow(UnauthorizedException);
      expect(authAuditService.logLoginFailed).toHaveBeenCalledWith(
        req,
        'Invalid credentials',
      );
      expect(sessionManager.issueTokens).not.toHaveBeenCalled();
    });

    it('requires a 2FA code when 2FA is enabled', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      twoFactorService.isEnabled.mockResolvedValue(true);

      await expect(
        service.login({ email: 'user@example.com', password: 'correct' } as any),
      ).rejects.toThrow(UnauthorizedException);
      expect(sessionManager.issueTokens).not.toHaveBeenCalled();
    });

    it('accepts a valid 2FA code', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      twoFactorService.isEnabled.mockResolvedValue(true);

      const result = await service.login({
        email: 'user@example.com',
        password: 'correct',
        totpCode: '123456',
      } as any);

      expect(result).toEqual(tokens);
      expect(twoFactorService.verify).toHaveBeenCalledWith('user-1', {
        token: '123456',
        backupCode: undefined,
      });
    });

    it('audits and rejects an invalid 2FA code', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      twoFactorService.isEnabled.mockResolvedValue(true);
      twoFactorService.verify.mockRejectedValue(new UnauthorizedException('bad code'));
      const req = makeRequest();

      await expect(
        service.login(
          { email: 'user@example.com', password: 'correct', totpCode: '000000' } as any,
          req,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(authAuditService.logLoginFailed).toHaveBeenCalledWith(req, 'Invalid 2FA code');
    });

    it('stores an IP-derived location when the user has no manual location', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      process.env.IP_GEOLOCATION_ENDPOINT = 'https://geo.test/';
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          latitude: 40.7,
          longitude: -74.0,
          city: 'New York',
          country: 'US',
        }),
      });
      (global as any).fetch = fetchMock;

      await service.login(
        { email: 'user@example.com', password: 'correct' } as any,
        makeRequest({ ip: '8.8.8.8' }),
      );

      expect(fetchMock).toHaveBeenCalledWith('https://geo.test/8.8.8.8');
      expect(usersService.updateLocation).toHaveBeenCalledWith('user-1', {
        latitude: 40.7,
        longitude: -74.0,
        city: 'New York',
        country: 'US',
        locationSource: 'ip',
      });
    });

    it('keeps a manual location and ignores private IPs', async () => {
      usersService.findByEmailWithPassword.mockResolvedValue(
        makeUser({ locationSource: 'manual' }),
      );

      await service.login(
        { email: 'user@example.com', password: 'correct' } as any,
        makeRequest({ ip: '8.8.8.8' }),
      );

      expect(usersService.updateLocation).not.toHaveBeenCalled();

      usersService.findByEmailWithPassword.mockResolvedValue(makeUser());
      await service.login(
        { email: 'user@example.com', password: 'correct' } as any,
        makeRequest({ ip: '10.0.0.5' }),
      );

      expect(usersService.updateLocation).not.toHaveBeenCalled();
    });
  });

  describe('register', () => {
    it('creates a user, sends a welcome email and returns the profile', async () => {
      const user = makeUser();
      usersService.createUser.mockResolvedValue(user);

      const result = await service.register({
        email: 'new@example.com',
        password: 'Password123!',
        name: 'New User',
        username: 'newuser',
      } as any);

      expect(result.id).toBe(user.id);
      expect(result.email).toBe(user.email);
      expect(passwordHasher.hash).toHaveBeenCalledWith('Password123!');
      expect(usersService.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'new@example.com',
          username: 'newuser',
          passwordHash: 'hashed:Password123!',
          referralCode: expect.any(String),
        }),
      );
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'new@example.com', template: 'welcome' }),
      );
    });

    it('generates a username when one is not supplied', async () => {
      usersService.createUser.mockResolvedValue(makeUser());

      await service.register({
        email: 'new@example.com',
        password: 'Password123!',
        name: 'New User',
      } as any);

      expect(usersService.createUser.mock.calls[0][0].username).toMatch(/^user_[a-f0-9]{16}$/);
    });

    it('records a referral when a valid ref code is supplied', async () => {
      const user = makeUser({ id: 'referred-user' });
      usersService.createUser.mockResolvedValue(user);
      usersService.findByReferralCode.mockImplementation(async (code: string) =>
        code === 'REFCODE' ? makeUser({ id: 'referrer-user' }) : null,
      );

      await service.register(
        { email: 'new@example.com', password: 'Password123!', name: 'New' } as any,
        'REFCODE',
      );

      expect(usersService.createReferral).toHaveBeenCalledWith({
        referrerId: 'referrer-user',
        referredUserId: 'referred-user',
      });
    });

    it('ignores unknown referral codes', async () => {
      usersService.createUser.mockResolvedValue(makeUser());
      usersService.findByReferralCode.mockResolvedValue(null);

      await service.register(
        { email: 'new@example.com', password: 'Password123!', name: 'New' } as any,
        'UNKNOWN',
      );

      expect(usersService.createReferral).not.toHaveBeenCalled();
    });

    it('does not fail registration when the welcome email fails', async () => {
      usersService.createUser.mockResolvedValue(makeUser());
      emailService.sendEmail.mockRejectedValue(new Error('smtp down'));

      const result = await service.register({
        email: 'new@example.com',
        password: 'Password123!',
        name: 'New',
      } as any);

      expect(result.id).toBe('user-1');
    });

    it('propagates duplicate account conflicts', async () => {
      usersService.createUser.mockRejectedValue(new ConflictException('Email in use'));

      await expect(
        service.register({
          email: 'dup@example.com',
          password: 'Password123!',
          name: 'Dup',
        } as any),
      ).rejects.toThrow(ConflictException);
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    const refreshToken = 'valid-refresh';
    const cacheKey = `auth:refresh:${refreshToken}`;

    it('rejects an empty refresh token', async () => {
      await expect(service.refresh('')).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token that fails JWT verification', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('expired'));

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a non-refresh JWT payload', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'access' });

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token that is not tracked in the cache', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'refresh' });

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token whose user no longer exists', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'refresh' });
      cacheStore.set(cacheKey, { userId: 'user-1' });
      usersService.findById.mockResolvedValue(null);

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
      expect(cacheManager.del).toHaveBeenCalledWith(cacheKey);
    });

    it('rotates a valid refresh token and tracks the new token', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1', type: 'refresh' });
      cacheStore.set(cacheKey, { userId: 'user-1' });
      usersService.findById.mockResolvedValue(makeUser());
      sessionManager.issueTokens.mockResolvedValue({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresIn: 3600,
      });
      const req = makeRequest();

      const result = await service.refresh(refreshToken, req);

      expect(result).toEqual({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        expiresIn: 3600,
      });
      expect(cacheManager.del).toHaveBeenCalledWith(cacheKey);
      expect(cacheStore.get('auth:refresh:new-refresh')).toEqual({ userId: 'user-1' });
      expect(sessionManager.issueTokens).toHaveBeenCalledWith(
        'user-1',
        'GWALLET',
        expect.objectContaining({ method: 'refresh' }),
      );
    });
  });

  describe('trackRefreshToken', () => {
    it('stores the refresh token with the user id', async () => {
      await service.trackRefreshToken('rt-1', 'user-1');

      expect(cacheStore.get('auth:refresh:rt-1')).toEqual({ userId: 'user-1' });
      expect(cacheManager.set).toHaveBeenCalledWith(
        'auth:refresh:rt-1',
        { userId: 'user-1' },
        30 * 24 * 60 * 60 * 1000,
      );
    });
  });

  describe('loginWithOAuth', () => {
    it('issues tokens and audits the login', async () => {
      const req = makeRequest();

      const result = await service.loginWithOAuth(makeUser() as any, 'google', req);

      expect(result).toEqual(tokens);
      expect(sessionManager.issueTokens).toHaveBeenCalledWith(
        'user-1',
        'GWALLET',
        expect.objectContaining({ method: 'google' }),
      );
      expect(authAuditService.logLogin).toHaveBeenCalledWith('user-1', req);
    });
  });

  describe('linkOAuthAccount', () => {
    it('rejects incomplete link parameters', async () => {
      await expect(service.linkOAuthAccount('', 'google', '123')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('rejects an identity already linked to another user', async () => {
      usersService.findByOAuthIdentity = jest
        .fn()
        .mockResolvedValue(makeUser({ id: 'other-user' }));
      const req = makeRequest();

      await expect(
        service.linkOAuthAccount('user-1', 'google', '123', req),
      ).rejects.toThrow(ConflictException);
      expect(authAuditService.logLoginFailed).toHaveBeenCalled();
    });

    it('is idempotent when the identity is already linked to the same user', async () => {
      usersService.findByOAuthIdentity = jest
        .fn()
        .mockResolvedValue(makeUser({ id: 'user-1' }));

      await expect(service.linkOAuthAccount('user-1', 'google', '123')).resolves.toEqual({
        linked: false,
      });
      expect(usersService.linkOAuthIdentity).not.toHaveBeenCalled();
    });

    it('links a new external identity', async () => {
      usersService.findByOAuthIdentity = jest.fn().mockResolvedValue(null);
      usersService.linkOAuthIdentity = jest.fn().mockResolvedValue(true);

      await expect(service.linkOAuthAccount('user-1', 'google', '123')).resolves.toEqual({
        linked: true,
      });
      expect(usersService.linkOAuthIdentity).toHaveBeenCalledWith('user-1', 'google', '123');
    });
  });

  describe('forgotPassword', () => {
    it('stores a reset token and emails an existing user', async () => {
      usersService.findByEmail.mockResolvedValue(makeUser());

      const result = await service.forgotPassword({ email: 'user@example.com' });

      expect(result).toEqual({
        message: 'If this email is registered, you will receive a reset link.',
      });
      expect(cacheManager.set).toHaveBeenCalledWith(
        expect.stringMatching(/^pwd_reset:/),
        'user-1',
        3600000,
      );
      expect(emailService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'user@example.com', template: 'password-reset' }),
      );
    });

    it('returns the same message and sends no email for an unknown user', async () => {
      usersService.findByEmail.mockRejectedValue(new NotFoundException());

      const result = await service.forgotPassword({ email: 'missing@example.com' });

      expect(result).toEqual({
        message: 'If this email is registered, you will receive a reset link.',
      });
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('rethrows unexpected lookup errors', async () => {
      usersService.findByEmail.mockRejectedValue(new Error('db down'));

      await expect(service.forgotPassword({ email: 'user@example.com' })).rejects.toThrow(
        'db down',
      );
    });
  });

  describe('resetPassword', () => {
    it('rejects an invalid or expired token', async () => {
      await expect(
        service.resetPassword({ token: 'bad', newPassword: 'NewPassword123!' }),
      ).rejects.toThrow(UnauthorizedException);
      expect(usersService.updatePassword).not.toHaveBeenCalled();
    });

    it('hashes the new password, stores it and consumes the token', async () => {
      cacheStore.set('pwd_reset:good', 'user-1');

      const result = await service.resetPassword({
        token: 'good',
        newPassword: 'NewPassword123!',
      });

      expect(result.message).toContain('successfully reset');
      expect(passwordHasher.hash).toHaveBeenCalledWith('NewPassword123!');
      expect(usersService.updatePassword).toHaveBeenCalledWith(
        'user-1',
        'hashed:NewPassword123!',
      );
      expect(cacheStore.has('pwd_reset:good')).toBe(false);
    });
  });

  describe('location helpers', () => {
    it('updates a manual location', async () => {
      await service.updateManualLocation('user-1', {
        latitude: 1,
        longitude: 2,
        city: 'Lagos',
        country: 'NG',
      });

      expect(usersService.updateLocation).toHaveBeenCalledWith('user-1', {
        latitude: 1,
        longitude: 2,
        city: 'Lagos',
        country: 'NG',
        locationSource: 'manual',
      });
    });

    it('returns the discovery location when coordinates exist', async () => {
      usersService.findById.mockResolvedValue(
        makeUser({ latitude: 6.5, longitude: 3.3, locationSource: 'ip' }),
      );

      await expect(service.getDiscoveryLocation('user-1')).resolves.toEqual({
        latitude: 6.5,
        longitude: 3.3,
        locationSource: 'ip',
      });
    });

    it('returns null when the user or coordinates are missing', async () => {
      usersService.findById.mockResolvedValue(makeUser({ latitude: null }));

      await expect(service.getDiscoveryLocation('user-1')).resolves.toBeNull();
    });
  });

  describe('verifySignature', () => {
    const createChallenge = async () => {
      const keypair = Keypair.random();
      const message = 'Sign this message';
      const signature = keypair.sign(Buffer.from(message)).toString('base64');
      return { keypair, message, signature };
    };

    it('rejects a locked account before checking the signature', async () => {
      const keypair = Keypair.random();
      cacheStore.set(`auth_lockout:${keypair.publicKey()}`, true);
      const req = makeRequest();

      await expect(
        service.verifySignature(
          { publicKey: keypair.publicKey(), message: 'm', signature: 's' },
          req,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(authAuditService.logLoginFailed).toHaveBeenCalledWith(req, 'Account locked');
    });

    it('maps a network mismatch rejection to an unauthorized error', async () => {
      const { keypair, message, signature } = await createChallenge();
      walletChallenges.assertBound.mockImplementation(() => {
        throw new WalletChallengeRejectedError('network_mismatch', 'wrong network');
      });

      await expect(
        service.verifySignature({
          publicKey: keypair.publicKey(),
          message,
          signature,
        }),
      ).rejects.toThrow(/not issued for this Stellar network/);
      expect(cacheStore.get(`auth_failed_attempts:${keypair.publicKey()}`)).toBe(1);
    });

    it('records a failed attempt and rejects an invalid signature', async () => {
      const { keypair, message } = await createChallenge();
      const other = Keypair.random();
      const badSignature = other.sign(Buffer.from(message)).toString('base64');
      const req = makeRequest();

      await expect(
        service.verifySignature(
          { publicKey: keypair.publicKey(), message, signature: badSignature },
          req,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(authAuditService.logLoginFailed).toHaveBeenCalledWith(req, 'Invalid signature');
      expect(cacheStore.get(`auth_failed_attempts:${keypair.publicKey()}`)).toBe(1);
    });

    it('maps a consume rejection to an unauthorized error', async () => {
      const { keypair, message, signature } = await createChallenge();
      usersService.findOrCreateByWalletAddress.mockResolvedValue(makeUser());
      walletChallenges.consume.mockRejectedValue(
        new WalletChallengeRejectedError('expired', 'expired'),
      );

      await expect(
        service.verifySignature({
          publicKey: keypair.publicKey(),
          message,
          signature,
        }),
      ).rejects.toThrow(/expired, already used, or not found/);
    });

    it('requires 2FA before consuming the challenge', async () => {
      const { keypair, message, signature } = await createChallenge();
      usersService.findOrCreateByWalletAddress.mockResolvedValue(makeUser());
      twoFactorService.isEnabled.mockResolvedValue(true);

      await expect(
        service.verifySignature({
          publicKey: keypair.publicKey(),
          message,
          signature,
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(walletChallenges.consume).not.toHaveBeenCalled();
    });

    it('verifies a valid signature, issues tokens and clears failed attempts', async () => {
      const { keypair, message, signature } = await createChallenge();
      const user = makeUser();
      usersService.findOrCreateByWalletAddress.mockResolvedValue(user);
      const req = makeRequest();
      cacheStore.set(`auth_failed_attempts:${keypair.publicKey()}`, 2);

      const result = await service.verifySignature(
        { publicKey: keypair.publicKey(), message, signature },
        req,
      );

      expect(result).toEqual(tokens);
      expect(walletChallenges.assertBound).toHaveBeenCalledWith(
        keypair.publicKey(),
        message,
        undefined,
      );
      expect(walletChallenges.consume).toHaveBeenCalledWith(keypair.publicKey(), message);
      expect(cacheStore.has(`auth_failed_attempts:${keypair.publicKey()}`)).toBe(false);
      expect(sessionManager.issueTokens).toHaveBeenCalledWith(
        user.id,
        keypair.publicKey(),
        expect.any(Object),
      );
      expect(authAuditService.logLogin).toHaveBeenCalledWith(user.id, req);
    });

    it('locks the account after five failed signatures', async () => {
      const { keypair, message } = await createChallenge();
      const other = Keypair.random();
      const badSignature = other.sign(Buffer.from(message)).toString('base64');

      for (let i = 0; i < 5; i++) {
        await expect(
          service.verifySignature({
            publicKey: keypair.publicKey(),
            message,
            signature: badSignature,
          }),
        ).rejects.toThrow(UnauthorizedException);
      }

      expect(cacheStore.has(`auth_lockout:${keypair.publicKey()}`)).toBe(true);

      await expect(
        service.verifySignature({
          publicKey: keypair.publicKey(),
          message,
          signature: badSignature,
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('unlockAccount', () => {
    it('clears lockout state, audits the event and returns a message', async () => {
      cacheStore.set('auth_lockout:GKEY', true);
      cacheStore.set('auth_failed_attempts:GKEY', 5);

      const result = await service.unlockAccount('GKEY');

      expect(result).toEqual({ message: 'Account unlocked' });
      expect(cacheStore.has('auth_lockout:GKEY')).toBe(false);
      expect(cacheStore.has('auth_failed_attempts:GKEY')).toBe(false);
      expect(authAuditService.logAuthEvent).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: '/auth/unlock' }),
      );
    });
  });
});

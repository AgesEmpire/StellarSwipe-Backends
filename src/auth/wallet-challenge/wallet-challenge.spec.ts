import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { FindOperator } from 'typeorm';
import { AuthService } from '../auth.service';
import { StellarConfigService } from '../../config/stellar.service';
import { WalletAuthChallenge } from './wallet-auth-challenge.entity';
import {
  formatChallengeMessage,
  parseChallengeMessage,
  WalletChallengeRejectedError,
  WalletChallengeService,
} from './wallet-challenge.service';
import { WalletChallengeCleanupService } from './wallet-challenge-cleanup.service';
import { buildNetworkIdentity, computeNetworkId, networkReferenceMatches } from './stellar-network-identity';

// ── In-memory stand-in for the wallet_auth_challenges table ────────────────
//
// Each mutating call yields once, then checks and writes synchronously, so
// interleaved calls see the same all-or-nothing outcome a single Postgres
// UPDATE/DELETE gives under row locking.

type Row = WalletAuthChallenge;

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as any)[key];
    if (expected instanceof FindOperator) {
      const value = expected.value as any;
      switch (expected.type) {
        case 'isNull':
          return actual === null || actual === undefined;
        case 'moreThan':
          return actual.getTime() > value.getTime();
        case 'lessThan':
          return actual.getTime() < value.getTime();
        case 'in':
          return (value as unknown[]).includes(actual);
        default:
          throw new Error(`Unsupported operator in test repository: ${expected.type}`);
      }
    }
    return actual === expected;
  });
}

class InMemoryChallengeRepository {
  rows: Row[] = [];
  private seq = 0;

  async insert(values: Partial<Row>) {
    await Promise.resolve();
    if (this.rows.some((r) => r.nonce === values.nonce)) throw new Error('duplicate nonce');
    this.rows.push({ id: `id-${++this.seq}`, createdAt: new Date(), ...values } as Row);
    return { identifiers: [], generatedMaps: [], raw: [] };
  }

  async update(where: Record<string, unknown>, set: Partial<Row>) {
    await Promise.resolve();
    const hit = this.rows.filter((r) => matches(r, where));
    hit.forEach((r) => Object.assign(r, set));
    return { affected: hit.length, raw: [], generatedMaps: [] };
  }

  async findOne({ where }: { where: Record<string, unknown> }) {
    await Promise.resolve();
    const row = this.rows.find((r) => matches(r, where));
    return row ? { ...row } : null;
  }

  async delete(where: Record<string, unknown>) {
    await Promise.resolve();
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !matches(r, where));
    return { affected: before - this.rows.length, raw: [] };
  }

  /** Supports exactly the SELECT the cleanup service issues. */
  createQueryBuilder() {
    let cutoff: Date;
    let limit = Infinity;
    const qb = {
      select: () => qb,
      where: (_sql: string, params: { cutoff: Date }) => {
        cutoff = params.cutoff;
        return qb;
      },
      orderBy: () => qb,
      limit: (n: number) => {
        limit = n;
        return qb;
      },
      getRawMany: async () => {
        await Promise.resolve();
        return this.rows
          .filter((r) => r.expiresAt.getTime() < cutoff.getTime())
          .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
          .slice(0, limit)
          .map((r) => ({ id: r.id }));
      },
    };
    return qb;
  }
}

// ── Fixtures ───────────────────────────────────────────────────────────────

function configService(values: Record<string, unknown> = {}): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

function stellarConfig(network: 'testnet' | 'public'): StellarConfigService {
  return new StellarConfigService(
    configService({
      'stellar.network': network,
      'stellar.networkPassphrase': network === 'public' ? Networks.PUBLIC : Networks.TESTNET,
    }),
  );
}

function challengeService(repo: InMemoryChallengeRepository, network: 'testnet' | 'public', ttlMs?: number) {
  return new WalletChallengeService(
    repo as any,
    stellarConfig(network),
    configService(ttlMs ? { WALLET_CHALLENGE_TTL_MS: String(ttlMs) } : {}),
  );
}

function authService(challenges: WalletChallengeService) {
  const cache = new Map<string, unknown>();
  const deps = {
    cache: {
      get: jest.fn(async (k: string) => cache.get(k)),
      set: jest.fn(async (k: string, v: unknown) => void cache.set(k, v)),
      del: jest.fn(async (k: string) => void cache.delete(k)),
    },
    users: { findOrCreateByWalletAddress: jest.fn(async () => ({ id: 'user-1' })) },
    audit: { logLoginFailed: jest.fn(async () => undefined), logLogin: jest.fn(async () => undefined) },
    sessions: {
      issueTokens: jest.fn(async () => ({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 900 })),
    },
    fingerprint: { checkAndRecord: jest.fn(async () => undefined) },
  };
  const service = new AuthService(
    {} as any,
    deps.users as any,
    deps.audit as any,
    deps.sessions as any,
    deps.fingerprint as any,
    {} as any,
    deps.cache as any,
    challenges,
  );
  return { service, deps };
}

function sign(kp: Keypair, message: string): string {
  return kp.sign(Buffer.from(message)).toString('base64');
}

const req = { ip: '127.0.0.1', headers: {} } as any;

// ── #1613 network binding ──────────────────────────────────────────────────

describe('Stellar network identity (#1613)', () => {
  it('derives the canonical name from the passphrase, not the configured label', () => {
    expect(buildNetworkIdentity(Networks.PUBLIC, 'mainnet').name).toBe('public');
    expect(buildNetworkIdentity(Networks.TESTNET, 'public').name).toBe('testnet');
    expect(buildNetworkIdentity('My Private Net ; 2026', 'Standalone').name).toBe('standalone');
  });

  it('uses SHA-256 of the passphrase as the network ID', () => {
    expect(computeNetworkId(Networks.TESTNET)).toBe(
      'cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472',
    );
  });

  it.each([
    ['public', true],
    ['mainnet', true],
    ['PUBNET', true],
    [Networks.PUBLIC, true],
    [computeNetworkId(Networks.PUBLIC), true],
    ['testnet', false],
    [Networks.TESTNET, false],
    [computeNetworkId(Networks.TESTNET), false],
  ])('matches client reference %s against the public network: %s', (ref, expected) => {
    expect(networkReferenceMatches(buildNetworkIdentity(Networks.PUBLIC), ref)).toBe(expected);
  });
});

describe('Wallet challenge issuance (#1613)', () => {
  it('embeds the canonical network identity in the signed text', async () => {
    const repo = new InMemoryChallengeRepository();
    const kp = Keypair.random();
    const issued = await challengeService(repo, 'testnet').issue(kp.publicKey());

    expect(issued.network).toBe('testnet');
    expect(issued.networkPassphrase).toBe(Networks.TESTNET);
    expect(issued.networkId).toBe(computeNetworkId(Networks.TESTNET));
    expect(issued.message).toContain(`Network: testnet`);
    expect(issued.message).toContain(`Network Passphrase: ${Networks.TESTNET}`);
    expect(issued.message).toContain(`Network ID: ${computeNetworkId(Networks.TESTNET)}`);
    expect(issued.message).toContain(`Account: ${kp.publicKey()}`);
    expect(parseChallengeMessage(issued.message)).toMatchObject({
      account: kp.publicKey(),
      networkId: issued.networkId,
      nonce: issued.nonce,
    });
    expect(repo.rows[0]).toMatchObject({ networkId: issued.networkId, consumedAt: null });
  });

  it('refuses to issue when the client says it is on another network', async () => {
    const repo = new InMemoryChallengeRepository();
    await expect(
      challengeService(repo, 'testnet').issue(Keypair.random().publicKey(), 'mainnet'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.rows).toHaveLength(0);
  });

  it('issues when the client names the server network by alias or ID', async () => {
    const repo = new InMemoryChallengeRepository();
    const svc = challengeService(repo, 'public');
    await expect(svc.issue(Keypair.random().publicKey(), 'mainnet')).resolves.toBeDefined();
    await expect(svc.issue(Keypair.random().publicKey(), computeNetworkId(Networks.PUBLIC))).resolves.toBeDefined();
  });

  it('parses only messages in the exact issued format', () => {
    const fields = {
      account: 'GABC',
      network: 'testnet',
      networkPassphrase: Networks.TESTNET,
      networkId: computeNetworkId(Networks.TESTNET),
      nonce: 'a'.repeat(64),
      issuedAt: '2026-12-18T00:00:00.000Z',
      expiresAt: '2026-12-18T00:05:00.000Z',
    };
    const message = formatChallengeMessage(fields);
    expect(parseChallengeMessage(message)).toEqual(fields);
    expect(parseChallengeMessage(`${message}\nExtra: 1`)).toBeNull();
    expect(parseChallengeMessage(message.replace('Nonce: ', 'Nonce:'))).toBeNull();
    expect(parseChallengeMessage('Sign this message to authenticate with StellarSwipe: abc')).toBeNull();
  });
});

describe('Cross-network replay rejection (#1613)', () => {
  it('rejects a testnet-signed challenge presented to a mainnet deployment, even with a shared store', async () => {
    const sharedRepo = new InMemoryChallengeRepository();
    const testnet = challengeService(sharedRepo, 'testnet');
    const mainnet = authService(challengeService(sharedRepo, 'public'));
    const kp = Keypair.random();

    const { message } = await testnet.issue(kp.publicKey());
    const signature = sign(kp, message);

    await expect(
      mainnet.service.verifySignature({ publicKey: kp.publicKey(), signature, message }, req),
    ).rejects.toThrow(/not issued for this Stellar network/);
    expect(mainnet.deps.sessions.issueTokens).not.toHaveBeenCalled();
    expect(mainnet.deps.audit.logLoginFailed).toHaveBeenCalledWith(req, 'Challenge rejected: network_mismatch');

    // The rejected replay did not consume the challenge on its real network.
    expect(sharedRepo.rows[0].consumedAt).toBeNull();
    const testnetAuth = authService(testnet);
    await expect(
      testnetAuth.service.verifySignature({ publicKey: kp.publicKey(), signature, message }),
    ).resolves.toMatchObject({ accessToken: 'access' });
  });

  it('rejects a message re-labelled for the server network (signature no longer matches)', async () => {
    const repo = new InMemoryChallengeRepository();
    const testnet = challengeService(repo, 'testnet');
    const mainnet = authService(challengeService(repo, 'public'));
    const kp = Keypair.random();

    const { message } = await testnet.issue(kp.publicKey());
    const signature = sign(kp, message);
    const relabelled = message
      .replace('Network: testnet', 'Network: public')
      .replace(Networks.TESTNET, Networks.PUBLIC)
      .replace(computeNetworkId(Networks.TESTNET), computeNetworkId(Networks.PUBLIC));

    await expect(
      mainnet.service.verifySignature({ publicKey: kp.publicKey(), signature, message: relabelled }),
    ).rejects.toThrow('Signature verification failed');
    expect(mainnet.deps.sessions.issueTokens).not.toHaveBeenCalled();
  });

  it('rejects verification when the client-declared network disagrees with the server', async () => {
    const repo = new InMemoryChallengeRepository();
    const challenges = challengeService(repo, 'testnet');
    const { service, deps } = authService(challenges);
    const kp = Keypair.random();
    const { message } = await challenges.issue(kp.publicKey());

    await expect(
      service.verifySignature({ publicKey: kp.publicKey(), signature: sign(kp, message), message, network: 'public' }),
    ).rejects.toThrow(/not issued for this Stellar network/);
    expect(deps.sessions.issueTokens).not.toHaveBeenCalled();
    expect(repo.rows[0].consumedAt).toBeNull();
  });

  it('accepts a matching client-declared network', async () => {
    const repo = new InMemoryChallengeRepository();
    const challenges = challengeService(repo, 'testnet');
    const { service } = authService(challenges);
    const kp = Keypair.random();
    const { message } = await challenges.issue(kp.publicKey(), 'testnet');

    await expect(
      service.verifySignature({ publicKey: kp.publicKey(), signature: sign(kp, message), message, network: 'testnet' }),
    ).resolves.toMatchObject({ accessToken: 'access' });
  });

  it('rejects a challenge issued to a different account', async () => {
    const repo = new InMemoryChallengeRepository();
    const challenges = challengeService(repo, 'testnet');
    const { service } = authService(challenges);
    const victim = Keypair.random();
    const attacker = Keypair.random();
    const { message } = await challenges.issue(victim.publicKey());

    await expect(
      service.verifySignature({ publicKey: attacker.publicKey(), signature: sign(attacker, message), message }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

// ── #1614 expiry + single use ──────────────────────────────────────────────

describe('Wallet challenge expiry and single use (#1614)', () => {
  const T0 = new Date('2026-12-18T10:00:00.000Z');
  const TTL = 5 * 60 * 1000;

  async function issued() {
    const repo = new InMemoryChallengeRepository();
    const challenges = challengeService(repo, 'testnet', TTL);
    const kp = Keypair.random();
    const { message } = await challenges.issue(kp.publicKey(), undefined, T0);
    return { repo, challenges, kp, message };
  }

  it('honours WALLET_CHALLENGE_TTL_MS', async () => {
    const { repo } = await issued();
    expect(repo.rows[0].expiresAt.getTime() - T0.getTime()).toBe(TTL);
  });

  it('accepts a challenge 1 ms before expiry', async () => {
    const { challenges, kp, message } = await issued();
    await expect(
      challenges.consume(kp.publicKey(), message, new Date(T0.getTime() + TTL - 1)),
    ).resolves.toBeUndefined();
  });

  it('rejects a challenge at the exact expiry instant', async () => {
    const { challenges, kp, message, repo } = await issued();
    await expect(
      challenges.consume(kp.publicKey(), message, new Date(T0.getTime() + TTL)),
    ).rejects.toMatchObject({ reason: 'expired' });
    expect(repo.rows[0].consumedAt).toBeNull();
  });

  it('rejects a challenge after expiry', async () => {
    const { challenges, kp, message } = await issued();
    await expect(
      challenges.consume(kp.publicKey(), message, new Date(T0.getTime() + TTL + 60_000)),
    ).rejects.toBeInstanceOf(WalletChallengeRejectedError);
  });

  it('enforces expiry through the full verify flow', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      jest.setSystemTime(T0);
      const repo = new InMemoryChallengeRepository();
      const challenges = challengeService(repo, 'testnet', TTL);
      const { service, deps } = authService(challenges);
      const kp = Keypair.random();
      const { message } = await challenges.issue(kp.publicKey());

      jest.setSystemTime(new Date(T0.getTime() + TTL));
      await expect(
        service.verifySignature({ publicKey: kp.publicKey(), signature: sign(kp, message), message }, req),
      ).rejects.toThrow(/expired, already used, or not found/);
      expect(deps.audit.logLoginFailed).toHaveBeenCalledWith(req, 'Challenge rejected: expired');
      expect(deps.sessions.issueTokens).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects replay of an already-used challenge', async () => {
    const { challenges, kp, message } = await issued();
    const { service } = authService(challenges);
    const dto = { publicKey: kp.publicKey(), signature: sign(kp, message), message };

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime(new Date(T0.getTime() + 1000));
    try {
      await expect(service.verifySignature(dto)).resolves.toMatchObject({ accessToken: 'access' });
      await expect(service.verifySignature(dto)).rejects.toBeInstanceOf(UnauthorizedException);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets exactly one of several concurrent verifications succeed', async () => {
    const { challenges, kp, message } = await issued();
    const { service, deps } = authService(challenges);
    const dto = { publicKey: kp.publicKey(), signature: sign(kp, message), message };

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.setSystemTime(new Date(T0.getTime() + 1000));
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () => service.verifySignature(dto)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(rejected).toHaveLength(4);
      rejected.forEach((r) => expect(r.reason).toBeInstanceOf(UnauthorizedException));
      expect(deps.sessions.issueTokens).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not consume a challenge when the signature is invalid', async () => {
    const { challenges, kp, message, repo } = await issued();
    const { service } = authService(challenges);
    await expect(
      service.verifySignature({ publicKey: kp.publicKey(), signature: sign(Keypair.random(), message), message }),
    ).rejects.toThrow('Signature verification failed');
    expect(repo.rows[0].consumedAt).toBeNull();
  });
});

describe('WalletChallengeCleanupService (#1614)', () => {
  const NOW = new Date('2026-12-18T12:00:00.000Z');
  const GRACE = 60_000;

  function cleanup(repo: InMemoryChallengeRepository, overrides: Record<string, string> = {}, lock?: any) {
    return new WalletChallengeCleanupService(
      repo as any,
      lock ?? { withLock: jest.fn(async (_k: string, _t: number, fn: () => Promise<unknown>) => ({ ran: true, result: await fn() })) },
      configService({ WALLET_CHALLENGE_CLEANUP_GRACE_MS: String(GRACE), ...overrides }),
    );
  }

  function seed(repo: InMemoryChallengeRepository, expiresAt: Date, consumedAt: Date | null = null) {
    const nonce = Math.random().toString(16).slice(2).padEnd(64, '0').slice(0, 64);
    repo.rows.push({
      id: `row-${repo.rows.length}-${nonce.slice(0, 6)}`,
      publicKey: 'G',
      nonce,
      networkName: 'testnet',
      networkPassphrase: Networks.TESTNET,
      networkId: computeNetworkId(Networks.TESTNET),
      message: 'm',
      issuedAt: new Date(expiresAt.getTime() - 300_000),
      expiresAt,
      consumedAt,
      createdAt: new Date(),
    });
  }

  it('deletes only challenges expired longer ago than the grace period', async () => {
    const repo = new InMemoryChallengeRepository();
    seed(repo, new Date(NOW.getTime() + 60_000)); // live
    seed(repo, new Date(NOW.getTime())); // expiring exactly now
    seed(repo, new Date(NOW.getTime() - GRACE + 1)); // expired, still within grace
    seed(repo, new Date(NOW.getTime() - GRACE)); // exactly at the cutoff
    seed(repo, new Date(NOW.getTime() - GRACE - 1)); // eligible
    seed(repo, new Date(NOW.getTime() - 3_600_000), new Date(NOW.getTime() - 3_700_000)); // consumed + eligible

    const result = await cleanup(repo).purgeExpired(NOW);

    expect(result).toEqual({ deleted: 2, batches: 1, hasMore: false });
    expect(repo.rows.map((r) => r.expiresAt.getTime()).sort()).toEqual(
      [NOW.getTime() - GRACE, NOW.getTime() - GRACE + 1, NOW.getTime(), NOW.getTime() + 60_000].sort(),
    );
  });

  it('bounds each run to batchSize * maxBatches and reports remaining work', async () => {
    const repo = new InMemoryChallengeRepository();
    for (let i = 0; i < 25; i++) seed(repo, new Date(NOW.getTime() - 3_600_000 - i * 1000));

    const svc = cleanup(repo, {
      WALLET_CHALLENGE_CLEANUP_BATCH_SIZE: '5',
      WALLET_CHALLENGE_CLEANUP_MAX_BATCHES: '3',
    });
    const deleteSpy = jest.spyOn(repo, 'delete');

    const first = await svc.purgeExpired(NOW);
    expect(first).toEqual({ deleted: 15, batches: 3, hasMore: true });
    expect(deleteSpy).toHaveBeenCalledTimes(3);
    expect(repo.rows).toHaveLength(10);

    const second = await svc.purgeExpired(NOW);
    expect(second.deleted).toBe(10);
    expect(repo.rows).toHaveLength(0);
  });

  it('never removes a challenge that a concurrent verification can still redeem', async () => {
    const repo = new InMemoryChallengeRepository();
    for (let i = 0; i < 10; i++) seed(repo, new Date(NOW.getTime() - 3_600_000 - i));
    const challenges = challengeService(repo, 'testnet');
    const kp = Keypair.random();
    const { message } = await challenges.issue(kp.publicKey(), undefined, new Date(NOW.getTime() - 1000));

    const [cleanupResult] = await Promise.all([
      cleanup(repo, { WALLET_CHALLENGE_CLEANUP_BATCH_SIZE: '2' }).purgeExpired(NOW),
      challenges.consume(kp.publicKey(), message, NOW),
    ]);

    expect(cleanupResult.deleted).toBe(10);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].consumedAt).toEqual(NOW);
  });

  it('skips the tick when another replica holds the lock', async () => {
    const repo = new InMemoryChallengeRepository();
    seed(repo, new Date(NOW.getTime() - 3_600_000));
    const lock = { withLock: jest.fn(async () => ({ ran: false })) };

    await cleanup(repo, {}, lock).handleCron();

    expect(lock.withLock).toHaveBeenCalledWith('wallet-auth-challenge-cleanup', expect.any(Number), expect.any(Function));
    expect(repo.rows).toHaveLength(1);
  });

  it('reports partial progress when the store fails mid-run', async () => {
    const repo = new InMemoryChallengeRepository();
    for (let i = 0; i < 4; i++) seed(repo, new Date(NOW.getTime() - 3_600_000 - i));
    const original = repo.delete.bind(repo);
    let calls = 0;
    jest.spyOn(repo, 'delete').mockImplementation(async (where) => {
      if (++calls === 2) throw new Error('connection reset');
      return original(where);
    });

    const result = await cleanup(repo, { WALLET_CHALLENGE_CLEANUP_BATCH_SIZE: '2' }).purgeExpired(NOW);
    expect(result).toEqual({ deleted: 2, batches: 1, hasMore: true });
  });

  it('falls back to safe defaults for invalid configuration', () => {
    const svc = cleanup(new InMemoryChallengeRepository(), {
      WALLET_CHALLENGE_CLEANUP_BATCH_SIZE: '-1',
      WALLET_CHALLENGE_CLEANUP_MAX_BATCHES: 'abc',
      WALLET_CHALLENGE_CLEANUP_GRACE_MS: '-5',
    });
    expect(svc.batchSize).toBe(500);
    expect(svc.maxBatches).toBe(20);
    expect(svc.graceMs).toBe(60_000);
  });
});

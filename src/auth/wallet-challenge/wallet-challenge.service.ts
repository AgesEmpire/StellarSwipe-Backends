import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { randomBytes } from 'crypto';
import { StellarConfigService } from '../../config/stellar.service';
import { WalletAuthChallenge } from './wallet-auth-challenge.entity';
import {
  buildNetworkIdentity,
  networkReferenceMatches,
  StellarNetworkIdentity,
} from './stellar-network-identity';

export const WALLET_CHALLENGE_HEADER = 'StellarSwipe wallet authentication';
const DEFAULT_TTL_MS = 5 * 60 * 1000;

/** Why a challenge could not be redeemed. Logged for audit; never shown verbatim to clients. */
export type WalletChallengeRejection =
  | 'malformed'
  | 'account_mismatch'
  | 'network_mismatch'
  | 'not_found'
  | 'already_used'
  | 'expired'
  | 'message_mismatch';

export class WalletChallengeRejectedError extends Error {
  constructor(readonly reason: WalletChallengeRejection, message: string) {
    super(message);
    this.name = 'WalletChallengeRejectedError';
  }
}

export interface IssuedWalletChallenge {
  message: string;
  nonce: string;
  network: string;
  networkPassphrase: string;
  networkId: string;
  issuedAt: string;
  expiresAt: string;
}

/** The fields embedded in a challenge message. */
export interface ParsedWalletChallenge {
  account: string;
  network: string;
  networkPassphrase: string;
  networkId: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
}

const FIELD_LABELS: Record<keyof ParsedWalletChallenge, string> = {
  account: 'Account',
  network: 'Network',
  networkPassphrase: 'Network Passphrase',
  networkId: 'Network ID',
  nonce: 'Nonce',
  issuedAt: 'Issued At',
  expiresAt: 'Expires At',
};

/**
 * Wallet sign-in challenges (#1613, #1614).
 *
 * #1613: every challenge embeds the server's canonical network identity
 * (name, passphrase and network ID) in the text the wallet signs. On verify
 * it is checked against both the server's configured network and the
 * network the client says it is on, so a signature made against testnet
 * can't be replayed against a mainnet deployment, or the reverse.
 *
 * #1614: challenges are rows with an expiry. Redemption is one conditional
 * UPDATE that only matches an unconsumed, unexpired row, so expiry is
 * enforced at verification time and concurrent verifications can't both
 * win. WalletChallengeCleanupService deletes expired rows.
 */
@Injectable()
export class WalletChallengeService {
  readonly ttlMs: number;

  constructor(
    @InjectRepository(WalletAuthChallenge)
    private readonly challenges: Repository<WalletAuthChallenge>,
    private readonly stellarConfig: StellarConfigService,
    configService: ConfigService,
  ) {
    const configured = Number(configService.get('WALLET_CHALLENGE_TTL_MS'));
    this.ttlMs = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TTL_MS;
  }

  /** The network this deployment authenticates against. */
  serverNetwork(): StellarNetworkIdentity {
    return buildNetworkIdentity(this.stellarConfig.networkPassphrase, this.stellarConfig.network);
  }

  async issue(publicKey: string, requestedNetwork?: string, now: Date = new Date()): Promise<IssuedWalletChallenge> {
    const network = this.serverNetwork();
    if (requestedNetwork && !networkReferenceMatches(network, requestedNetwork)) {
      throw new BadRequestException(
        `This server authenticates against the "${network.name}" Stellar network. Switch your wallet to that network and request a new challenge.`,
      );
    }

    const fields: ParsedWalletChallenge = {
      account: publicKey,
      network: network.name,
      networkPassphrase: network.passphrase,
      networkId: network.networkId,
      nonce: randomBytes(32).toString('hex'),
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
    };
    const message = formatChallengeMessage(fields);

    await this.challenges.insert({
      publicKey,
      nonce: fields.nonce,
      networkName: network.name,
      networkPassphrase: network.passphrase,
      networkId: network.networkId,
      message,
      issuedAt: now,
      expiresAt: new Date(fields.expiresAt),
      consumedAt: null,
    });

    return {
      message,
      nonce: fields.nonce,
      network: network.name,
      networkPassphrase: network.passphrase,
      networkId: network.networkId,
      issuedAt: fields.issuedAt,
      expiresAt: fields.expiresAt,
    };
  }

  /**
   * Checks, before any signature work, that the signed text names this account
   * and this server's network, and that the client's stated network (if any)
   * agrees. Returns the parsed fields.
   */
  assertBound(publicKey: string, message: string, requestedNetwork?: string): ParsedWalletChallenge {
    const parsed = parseChallengeMessage(message);
    if (!parsed) {
      throw new WalletChallengeRejectedError('malformed', 'Challenge message is not in the expected format.');
    }
    if (parsed.account !== publicKey) {
      throw new WalletChallengeRejectedError('account_mismatch', 'Challenge was issued for a different account.');
    }

    const network = this.serverNetwork();
    const signedForServerNetwork =
      parsed.networkId === network.networkId &&
      parsed.networkPassphrase === network.passphrase &&
      parsed.network === network.name;
    if (!signedForServerNetwork) {
      throw new WalletChallengeRejectedError(
        'network_mismatch',
        'Challenge was issued for a different Stellar network.',
      );
    }
    if (requestedNetwork && !networkReferenceMatches(network, requestedNetwork)) {
      throw new WalletChallengeRejectedError(
        'network_mismatch',
        'Requested Stellar network does not match the network this server authenticates against.',
      );
    }
    return parsed;
  }

  /**
   * Atomically marks the challenge used. Exactly one caller can succeed for a
   * given challenge, and only while it is unexpired: `expires_at > now` is part
   * of the same UPDATE, so a challenge is dead at its expiry instant.
   */
  async consume(publicKey: string, message: string, now: Date = new Date()): Promise<void> {
    const parsed = this.assertBound(publicKey, message);

    const result = await this.challenges.update(
      {
        nonce: parsed.nonce,
        publicKey,
        networkId: parsed.networkId,
        message,
        consumedAt: IsNull(),
        expiresAt: MoreThan(now),
      },
      { consumedAt: now },
    );

    if ((result.affected ?? 0) === 1) return;
    throw await this.explainRejection(parsed.nonce, publicKey, parsed.networkId, message, now);
  }

  /** Not atomic; used only to pick an accurate error after the UPDATE matched nothing. */
  private async explainRejection(
    nonce: string,
    publicKey: string,
    networkId: string,
    message: string,
    now: Date,
  ): Promise<WalletChallengeRejectedError> {
    const row = await this.challenges.findOne({ where: { nonce } });
    if (!row) {
      return new WalletChallengeRejectedError('not_found', 'Challenge not found or already cleaned up.');
    }
    if (row.publicKey !== publicKey || row.networkId !== networkId || row.message !== message) {
      return new WalletChallengeRejectedError('message_mismatch', 'Signed message does not match the issued challenge.');
    }
    if (row.consumedAt) {
      return new WalletChallengeRejectedError('already_used', 'Challenge has already been used.');
    }
    if (row.expiresAt.getTime() <= now.getTime()) {
      return new WalletChallengeRejectedError('expired', 'Challenge has expired.');
    }
    // Matched on read but not on update: another verification won the race.
    return new WalletChallengeRejectedError('already_used', 'Challenge has already been used.');
  }
}

export function formatChallengeMessage(fields: ParsedWalletChallenge): string {
  const lines = (Object.keys(FIELD_LABELS) as (keyof ParsedWalletChallenge)[]).map(
    (key) => `${FIELD_LABELS[key]}: ${fields[key]}`,
  );
  return [WALLET_CHALLENGE_HEADER, '', ...lines].join('\n');
}

/** Strict inverse of formatChallengeMessage; returns null for anything else. */
export function parseChallengeMessage(message: string): ParsedWalletChallenge | null {
  if (typeof message !== 'string') return null;
  const lines = message.split('\n');
  const keys = Object.keys(FIELD_LABELS) as (keyof ParsedWalletChallenge)[];
  if (lines.length !== keys.length + 2 || lines[0] !== WALLET_CHALLENGE_HEADER || lines[1] !== '') {
    return null;
  }

  const parsed: Partial<ParsedWalletChallenge> = {};
  for (let i = 0; i < keys.length; i++) {
    const prefix = `${FIELD_LABELS[keys[i]]}: `;
    const line = lines[i + 2];
    if (!line.startsWith(prefix)) return null;
    const value = line.slice(prefix.length);
    if (value.length === 0) return null;
    parsed[keys[i]] = value;
  }

  const result = parsed as ParsedWalletChallenge;
  if (!/^[0-9a-f]{64}$/.test(result.nonce) || !/^[0-9a-f]{64}$/.test(result.networkId)) {
    return null;
  }
  return result;
}

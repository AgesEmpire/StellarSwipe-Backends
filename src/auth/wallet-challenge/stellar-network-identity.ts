import { createHash } from 'crypto';
import { Networks } from '@stellar/stellar-sdk';

/**
 * Canonical identity of a Stellar network (#1613).
 *
 * `networkId` is the SHA-256 of the network passphrase, which is the same
 * value Stellar mixes into every transaction signature to stop transactions
 * from being replayed across networks. Wallet sign-in challenges carry it
 * for the same reason.
 */
export interface StellarNetworkIdentity {
  /** Short canonical name: public, testnet, futurenet, or the configured name for custom networks. */
  name: string;
  passphrase: string;
  /** Lowercase hex SHA-256 of the passphrase. */
  networkId: string;
}

const KNOWN_NETWORK_NAMES: Record<string, string> = {
  [Networks.PUBLIC]: 'public',
  [Networks.TESTNET]: 'testnet',
  [Networks.FUTURENET]: 'futurenet',
};

/** Names clients commonly use for the same network. */
const NAME_ALIASES: Record<string, string> = {
  public: 'public',
  pubnet: 'public',
  mainnet: 'public',
  testnet: 'testnet',
  futurenet: 'futurenet',
};

export function computeNetworkId(passphrase: string): string {
  return createHash('sha256').update(passphrase, 'utf8').digest('hex');
}

/**
 * Builds the identity from the server's configured passphrase. The passphrase
 * is the authority: the name is derived from it for the well-known networks
 * so a mislabelled STELLAR_NETWORK can't change what clients are told.
 */
export function buildNetworkIdentity(
  passphrase: string,
  configuredName?: string,
): StellarNetworkIdentity {
  const name =
    KNOWN_NETWORK_NAMES[passphrase] ??
    (configuredName ? configuredName.trim().toLowerCase() : 'custom');
  return { name, passphrase, networkId: computeNetworkId(passphrase) };
}

/**
 * True when a client-supplied network reference names `identity`. Accepts the
 * canonical name or a common alias ("mainnet"), the exact passphrase, or the
 * hex network ID.
 */
export function networkReferenceMatches(
  identity: StellarNetworkIdentity,
  reference: string,
): boolean {
  const raw = reference.trim();
  if (raw === identity.passphrase) return true;

  const lower = raw.toLowerCase();
  if (/^[0-9a-f]{64}$/.test(lower)) return lower === identity.networkId;

  const canonical = NAME_ALIASES[lower] ?? lower;
  return canonical === identity.name;
}

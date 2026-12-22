export type IssuerMetadataState = 'fresh' | 'stale' | 'absent' | 'unavailable';

export interface IssuerMetadata {
  issuer: string;
  domain?: string;
  verified: boolean;
}

export interface IssuerMetadataEntry {
  state: IssuerMetadataState;
  metadata: IssuerMetadata | null;
  source: string;
  expiresAt: number;
  fetchedAt: number;
}

export interface IssuerMetadataCacheOptions {
  maxEntries?: number;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_POSITIVE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_NEGATIVE_TTL_MS = 30 * 1000;

/**
 * Bounded cache for issuer metadata. Every entry records the source it came
 * from and an absolute expiry. Absent (negative) results get a shorter TTL
 * than positive ones, and failed lookups are recorded as `unavailable` so a
 * caller can never mistake a failure for a verified issuer.
 */
export class IssuerMetadataCache {
  private readonly entries = new Map<string, IssuerMetadataEntry>();
  private readonly maxEntries: number;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;
  private readonly now: () => number;

  constructor(options: IssuerMetadataCacheOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.positiveTtlMs = options.positiveTtlMs ?? DEFAULT_POSITIVE_TTL_MS;
    this.negativeTtlMs = options.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): IssuerMetadataEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  setPositive(key: string, metadata: IssuerMetadata, source: string): IssuerMetadataEntry {
    return this.store(key, {
      state: 'fresh',
      metadata,
      source,
      fetchedAt: this.now(),
      expiresAt: this.now() + this.positiveTtlMs,
    });
  }

  setAbsent(key: string, source: string): IssuerMetadataEntry {
    return this.store(key, {
      state: 'absent',
      metadata: null,
      source,
      fetchedAt: this.now(),
      expiresAt: this.now() + this.negativeTtlMs,
    });
  }

  setUnavailable(key: string, source: string): IssuerMetadataEntry {
    return this.store(key, {
      state: 'unavailable',
      metadata: null,
      source,
      fetchedAt: this.now(),
      expiresAt: this.now() + this.negativeTtlMs,
    });
  }

  /** Marks an existing entry as stale so callers can serve it while refreshing. */
  markStale(key: string): IssuerMetadataEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    const stale: IssuerMetadataEntry = { ...entry, state: 'stale' };
    this.entries.set(key, stale);
    return stale;
  }

  clear(): void {
    this.entries.clear();
  }

  private store(key: string, entry: IssuerMetadataEntry): IssuerMetadataEntry {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, entry);
    return entry;
  }
}

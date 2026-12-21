import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { QuoteSnapshot } from './quote-snapshot.entity';
import {
  QuoteSide,
  TradeQuoteRequest,
  TradeQuoteResponse,
  TradeQuoteService,
} from './trade-quote.service';

export const QUOTE_SNAPSHOT_TTL_SECONDS = 30;

export interface QuoteSnapshotResponse {
  id: string;
  walletAddress: string;
  intentId: string | null;
  baseAsset: string;
  counterAsset: string;
  side: QuoteSide;
  amount: string;
  price: string;
  referencePrice: string;
  estimatedTotal: string;
  fees: { platformFee: string; networkFeeXlm: string };
  sufficientLiquidity: boolean;
  source: string;
  quotedAt: string;
  createdAt: string;
  expiresAt: string;
  /** True once expiresAt has passed; stale snapshots are never usable to trade. */
  stale: boolean;
}

export interface CaptureQuoteSnapshotInput extends TradeQuoteRequest {
  walletAddress: string;
  userId?: string | null;
}

/**
 * Immutable, wallet-scoped quote snapshots for trade review (#1590).
 *
 * Capture reads a live quote and appends a row; nothing is ever updated except
 * the one-time intent association. Reads are always scoped to the wallet, and
 * stale or unavailable quotes are surfaced as typed errors rather than being
 * silently returned as usable.
 */
@Injectable()
export class QuoteSnapshotService {
  constructor(
    @InjectRepository(QuoteSnapshot)
    private readonly repo: Repository<QuoteSnapshot>,
    private readonly quotes: TradeQuoteService,
  ) {}

  private get ttlSeconds(): number {
    return QUOTE_SNAPSHOT_TTL_SECONDS;
  }

  /** Platform fee applied to the quoted total, in basis points. */
  private get platformFeeBps(): number {
    return Number(process.env.QUOTE_SNAPSHOT_PLATFORM_FEE_BPS ?? 0);
  }

  /** Flat network fee estimate per quote, in XLM. */
  private get networkFeeXlm(): number {
    return Number(process.env.QUOTE_SNAPSHOT_NETWORK_FEE_XLM ?? 0.00001);
  }

  async capture(
    input: CaptureQuoteSnapshotInput,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse> {
    let quote: TradeQuoteResponse;
    try {
      quote = await this.quotes.getQuote(
        {
          baseAsset: input.baseAsset,
          counterAsset: input.counterAsset,
          side: input.side,
          amount: input.amount,
        },
        now,
      );
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        throw new ServiceUnavailableException({
          code: 'QUOTE_UNAVAILABLE',
          message: 'No quote is available for this trade review',
        });
      }
      throw error;
    }

    const capturedAt = now();
    const expiresAt = new Date(capturedAt.getTime() + this.ttlSeconds * 1000);

    const row = this.repo.create({
      walletAddress: input.walletAddress,
      userId: input.userId ?? null,
      intentId: null,
      baseAsset: quote.baseAsset,
      counterAsset: quote.counterAsset,
      side: quote.side,
      amount: quote.amount,
      price: quote.price,
      referencePrice: quote.referencePrice,
      estimatedTotal: quote.estimatedTotal,
      platformFee: (Number(quote.estimatedTotal) * this.platformFeeBps / 10_000).toFixed(8),
      networkFeeXlm: this.networkFeeXlm.toFixed(8),
      sufficientLiquidity: quote.sufficientLiquidity,
      source: quote.source.selected,
      quotedAt: new Date(quote.source.quotedAt),
      expiresAt,
    });

    const saved = await this.repo.save(row);
    return this.toResponse(saved, capturedAt);
  }

  async listForWallet(
    walletAddress: string,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse[]> {
    const rows = await this.repo.find({
      where: { walletAddress },
      order: { createdAt: 'DESC' },
      take: 100,
    });
    const at = now();
    return rows.map((row) => this.toResponse(row, at));
  }

  async getForWallet(
    walletAddress: string,
    id: string,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse> {
    const row = await this.repo.findOne({ where: { id, walletAddress } });
    if (!row) {
      throw new NotFoundException({
        code: 'QUOTE_SNAPSHOT_NOT_FOUND',
        message: 'Quote snapshot not found for this wallet',
      });
    }
    return this.toResponse(row, now());
  }

  /**
   * Associates a snapshot with a trade intent. The association is written once:
   * re-associating the same intent is idempotent, a different intent is a
   * conflict, and the snapshot's quote data is never rewritten.
   */
  async associateWithIntent(
    walletAddress: string,
    id: string,
    intentId: string,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse> {
    const row = await this.repo.findOne({ where: { id, walletAddress } });
    if (!row) {
      throw new NotFoundException({
        code: 'QUOTE_SNAPSHOT_NOT_FOUND',
        message: 'Quote snapshot not found for this wallet',
      });
    }
    if (row.intentId && row.intentId !== intentId) {
      throw new ConflictException({
        code: 'QUOTE_SNAPSHOT_ALREADY_ASSOCIATED',
        message: 'Quote snapshot is already associated with another intent',
      });
    }
    if (this.isStale(row, now())) {
      throw new GoneException({
        code: 'QUOTE_SNAPSHOT_STALE',
        message: 'Quote snapshot expired; capture a new quote before trading',
        expiredAt: row.expiresAt.toISOString(),
      });
    }
    if (!row.intentId) {
      await this.repo.update({ id: row.id, walletAddress }, { intentId });
      row.intentId = intentId;
    }
    return this.toResponse(row, now());
  }

  private isStale(row: QuoteSnapshot, at: Date): boolean {
    return at.getTime() > row.expiresAt.getTime();
  }

  private toResponse(row: QuoteSnapshot, at: Date): QuoteSnapshotResponse {
    return {
      id: row.id,
      walletAddress: row.walletAddress,
      intentId: row.intentId ?? null,
      baseAsset: row.baseAsset,
      counterAsset: row.counterAsset,
      side: row.side,
      amount: row.amount,
      price: row.price,
      referencePrice: row.referencePrice,
      estimatedTotal: row.estimatedTotal,
      fees: {
        platformFee: row.platformFee,
        networkFeeXlm: row.networkFeeXlm,
      },
      sufficientLiquidity: row.sufficientLiquidity,
      source: row.source,
      quotedAt: row.quotedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      stale: this.isStale(row, at),
    };
  }
}

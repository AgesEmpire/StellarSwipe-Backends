import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { QuoteSnapshot } from './entities/quote-snapshot.entity';
import { CreateQuoteSnapshotDto } from './dto/create-quote-snapshot.dto';
import {
  QuoteSide,
  QuoteSourceDetails,
  TradeQuoteRequest,
  TradeQuoteResponse,
  TradeQuoteService,
} from './trade-quote.service';

export const DEFAULT_QUOTE_SNAPSHOT_TTL_SECONDS = 30;

export type QuoteSnapshotStatus = 'valid' | 'stale' | 'unavailable';

export interface QuoteSnapshotResponse {
  id: string;
  walletAddress: string;
  intentId: string | null;
  baseAsset: string;
  counterAsset: string;
  side: QuoteSide;
  amount: string;
  feeAmount: string;
  price: string;
  referencePrice: string;
  estimatedTotal: string;
  sufficientLiquidity: boolean;
  source: QuoteSourceDetails;
  generatedAt: string;
  createdAt: string;
  expiresAt: string;
  status: QuoteSnapshotStatus;
  usable: boolean;
  stale: boolean;
}

/**
 * Append-only store for quotes used during trade review. A snapshot captures
 * the request inputs, the exact quote response, fees, source, timestamps and
 * expiry, scoped to the authenticated wallet that created it.
 */
@Injectable()
export class QuoteSnapshotService {
  constructor(
    @InjectRepository(QuoteSnapshot)
    private readonly snapshots: Repository<QuoteSnapshot>,
    private readonly quotes: TradeQuoteService,
  ) {}

  async createSnapshot(
    walletAddress: string,
    dto: CreateQuoteSnapshotDto,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse> {
    const capturedAt = now();
    const frozenClock = () => capturedAt;
    const request: TradeQuoteRequest = {
      baseAsset: dto.baseAsset,
      counterAsset: dto.counterAsset,
      side: dto.side,
      amount: dto.amount,
    };
    const quote = await this.quotes.getQuote(request, frozenClock);
    const ttlSeconds = dto.ttlSeconds ?? DEFAULT_QUOTE_SNAPSHOT_TTL_SECONDS;
    const expiresAt = new Date(capturedAt.getTime() + ttlSeconds * 1000);

    const record = this.snapshots.create({
      walletAddress,
      intentId: dto.intentId ?? null,
      baseAsset: quote.baseAsset,
      counterAsset: quote.counterAsset,
      side: quote.side,
      amount: quote.amount,
      feeAmount: dto.feeAmount ?? '0',
      price: quote.price,
      referencePrice: quote.referencePrice,
      estimatedTotal: quote.estimatedTotal,
      sufficientLiquidity: quote.sufficientLiquidity,
      quoteGeneratedAt: quote.generatedAt,
      sourceSelected: quote.source.selected,
      sourcePreferred: quote.source.preferred,
      sourceFallback: quote.source.fallback,
      sourceFallbackReason: quote.source.fallbackReason,
      sourceQuotedAt: quote.source.quotedAt,
      sourceAttempts: quote.source.attempts.map((attempt) => ({ ...attempt })),
      response: quote,
      expiresAt,
      createdAt: capturedAt,
    });
    const saved = await this.snapshots.save(record);
    return this.toResponse(saved, capturedAt);
  }

  async listSnapshots(
    walletAddress: string,
    intentId?: string,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse[]> {
    const where = intentId
      ? { walletAddress, intentId }
      : { walletAddress };
    const rows = await this.snapshots.find({
      where,
      order: { createdAt: 'DESC' },
    });
    const currentTime = now();
    return rows.map((row) => this.toResponse(row, currentTime));
  }

  async getSnapshot(
    walletAddress: string,
    id: string,
    now: () => Date = () => new Date(),
  ): Promise<QuoteSnapshotResponse> {
    const snapshot = await this.snapshots.findOne({
      where: { id, walletAddress },
    });
    if (!snapshot) {
      throw new NotFoundException('Quote snapshot not found');
    }
    return this.toResponse(snapshot, now());
  }

  evaluateStatus(
    snapshot: Pick<QuoteSnapshot, 'response' | 'expiresAt'>,
    now: Date,
  ): QuoteSnapshotStatus {
    const response = snapshot?.response;
    const hasUsableQuote =
      !!response &&
      !!response.price &&
      typeof response.price === 'string' &&
      !!response.source &&
      typeof response.source.selected === 'string' &&
      response.source.selected.length > 0;
    if (!hasUsableQuote) {
      return 'unavailable';
    }
    const expiresAt =
      snapshot.expiresAt instanceof Date
        ? snapshot.expiresAt
        : new Date(snapshot.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || now.getTime() >= expiresAt.getTime()) {
      return 'stale';
    }
    return 'valid';
  }

  private toResponse(
    snapshot: QuoteSnapshot,
    now: Date,
  ): QuoteSnapshotResponse {
    const status = this.evaluateStatus(snapshot, now);
    return {
      id: snapshot.id,
      walletAddress: snapshot.walletAddress,
      intentId: snapshot.intentId ?? null,
      baseAsset: snapshot.baseAsset,
      counterAsset: snapshot.counterAsset,
      side: snapshot.side,
      amount: snapshot.amount,
      feeAmount: snapshot.feeAmount,
      price: snapshot.price,
      referencePrice: snapshot.referencePrice,
      estimatedTotal: snapshot.estimatedTotal,
      sufficientLiquidity: snapshot.sufficientLiquidity,
      source: snapshot.source ?? snapshot.response?.source,
      generatedAt: snapshot.quoteGeneratedAt,
      createdAt: this.toIso(snapshot.createdAt),
      expiresAt: this.toIso(snapshot.expiresAt),
      status,
      usable: status === 'valid',
      stale: status === 'stale',
    };
  }

  private toIso(value: Date | string): string {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
  }
}

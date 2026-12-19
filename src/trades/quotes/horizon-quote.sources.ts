import { Injectable } from '@nestjs/common';
import * as StellarSdk from '@stellar/stellar-sdk';
import { StellarConfigService } from '../../config/stellar.service';
import { parseStellarAsset } from '../close-all/horizon-orderbook-quote.source';
import { estimateFill } from '../close-all/orderbook-estimate';
import { MarketQuote, TradeQuoteRequest, TradeQuoteSource } from './trade-quote.service';

/** Preferred source: walks the live SDEX order book for the requested size. */
@Injectable()
export class HorizonOrderbookTradeQuoteSource implements TradeQuoteSource {
  readonly id = 'horizon-orderbook';
  private server?: StellarSdk.Horizon.Server;

  constructor(private readonly stellarConfig: StellarConfigService) {}

  async quote(request: TradeQuoteRequest): Promise<MarketQuote | null> {
    const base = parseStellarAsset(request.baseAsset);
    const counter = parseStellarAsset(request.counterAsset);
    if (!base || !counter) return null;

    this.server ??= new StellarSdk.Horizon.Server(this.stellarConfig.horizonUrl);
    const book: any = await this.server.orderbook(base, counter).limit(200).call();
    // Buying base consumes asks; selling base consumes bids.
    const side = request.side === 'buy' ? 'asks' : 'bids';
    const fill = estimateFill(book[side] ?? [], request.amount, side);
    if (!fill) return null;
    return {
      price: fill.averagePrice,
      referencePrice: fill.bestPrice,
      sufficientLiquidity: fill.sufficientLiquidity,
      observedAt: new Date(),
    };
  }
}

/** Fallback source: most recent executed SDEX trade for the pair. */
@Injectable()
export class HorizonRecentTradesQuoteSource implements TradeQuoteSource {
  readonly id = 'horizon-recent-trades';
  private server?: StellarSdk.Horizon.Server;

  constructor(private readonly stellarConfig: StellarConfigService) {}

  async quote(request: TradeQuoteRequest): Promise<MarketQuote | null> {
    const base = parseStellarAsset(request.baseAsset);
    const counter = parseStellarAsset(request.counterAsset);
    if (!base || !counter) return null;

    this.server ??= new StellarSdk.Horizon.Server(this.stellarConfig.horizonUrl);
    const page: any = await this.server
      .trades()
      .forAssetPair(base, counter)
      .order('desc')
      .limit(1)
      .call();
    const last = page?.records?.[0];
    if (!last?.price?.n || !last?.price?.d) return null;
    const price = Number(last.price.n) / Number(last.price.d);
    if (!(price > 0)) return null;
    return {
      price,
      referencePrice: price,
      // Last-trade data says nothing about current depth.
      sufficientLiquidity: false,
      observedAt: last.ledger_close_time ? new Date(last.ledger_close_time) : new Date(),
    };
  }
}

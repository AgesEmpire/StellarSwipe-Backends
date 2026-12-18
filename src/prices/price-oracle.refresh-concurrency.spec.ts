import { PriceOracleService } from './price-oracle.service';
import { PriceRefreshConcurrencyService } from './refresh/price-refresh-concurrency.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function build(config: Record<string, string>) {
  const repo = {
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => v),
    findOne: jest.fn(async () => null),
  };
  const cache = { get: jest.fn(async () => undefined), set: jest.fn(async () => undefined) };
  const events = { emit: jest.fn() };
  const sdex = { getPrice: jest.fn() };
  const coingecko = { getPrice: jest.fn() };
  const stellarExpert = { getPrice: jest.fn() };
  const concurrency = new PriceRefreshConcurrencyService(
    { get: (key: string) => config[key] } as any,
    events as any,
  );
  const service = new PriceOracleService(
    repo as any,
    cache as any,
    events as any,
    sdex as any,
    coingecko as any,
    stellarExpert as any,
    concurrency,
  );
  return { service, sdex, coingecko, stellarExpert, concurrency };
}

describe('PriceOracleService refresh concurrency (#1619)', () => {
  it('bounds parallel upstream calls per provider during an hourly refresh', async () => {
    const { service, sdex, coingecko, stellarExpert, concurrency } = build({
      PRICE_REFRESH_PROVIDER_CONCURRENCY: '1',
      PRICE_REFRESH_GLOBAL_CONCURRENCY: '2',
    });
    let active = 0;
    let peak = 0;
    const slowPrice = (source: string) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setImmediate(r));
      active--;
      return { price: 1, source, timestamp: new Date() };
    };
    sdex.getPrice.mockImplementation(slowPrice('SDEX'));
    coingecko.getPrice.mockImplementation(slowPrice('CoinGecko'));
    stellarExpert.getPrice.mockImplementation(slowPrice('StellarExpert'));

    await service.captureHourlySnapshots();

    expect(sdex.getPrice).toHaveBeenCalledTimes(3);
    expect(peak).toBeLessThanOrEqual(2);
    const stats = concurrency.getStats();
    expect(stats.global.maxObservedActive).toBe(2);
    expect(stats.providers.every((p) => p.maxObservedActive === 1)).toBe(true);
    expect(stats.global.deferred).toBeGreaterThan(0);
    expect(service.getRefreshConcurrencyStats()).toEqual(stats);
  });

  it('treats a backpressure rejection as a failed source and aggregates the rest', async () => {
    const { service, sdex, coingecko, stellarExpert } = build({
      PRICE_REFRESH_PROVIDER_LIMITS: 'coingecko=1',
      PRICE_REFRESH_MAX_QUEUE_PER_PROVIDER: '0',
    });
    const stuck = deferred<any>();
    coingecko.getPrice.mockReturnValueOnce(stuck.promise);
    sdex.getPrice.mockResolvedValue({ price: 0.1, source: 'SDEX', timestamp: new Date() });
    stellarExpert.getPrice.mockResolvedValue({
      price: 0.1,
      source: 'StellarExpert',
      timestamp: new Date(),
    });

    // First refresh occupies coingecko's only slot.
    const first = service.getPrice('XLM-USDC');
    // Second refresh cannot queue for coingecko and degrades gracefully.
    const second = await service.getPrice('BTC-USDC');

    expect(coingecko.getPrice).toHaveBeenCalledTimes(1);
    expect(second.sourcesUsed).toEqual(['SDEX', 'StellarExpert']);
    expect(second.price).toBe(0.1);

    stuck.resolve({ price: 0.1, source: 'CoinGecko', timestamp: new Date() });
    await expect(first).resolves.toMatchObject({ assetPair: 'XLM-USDC' });
  });
});

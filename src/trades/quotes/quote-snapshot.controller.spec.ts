import { UnauthorizedException } from '@nestjs/common';
import { QuoteSnapshotController } from './quote-snapshot.controller';

function response(id = 'snap-1') {
  return {
    id,
    walletAddress: 'G-WALLET-1',
    intentId: 'intent-1',
    baseAsset: 'XLM',
    counterAsset: 'USDC',
    side: 'buy' as const,
    amount: '1.00000000',
    feeAmount: '0',
    price: '2.00000000',
    referencePrice: '1.95000000',
    estimatedTotal: '2.00000000',
    sufficientLiquidity: true,
    source: {
      selected: 'horizon-orderbook',
      preferred: 'horizon-orderbook',
      fallback: false,
      fallbackReason: null,
      quotedAt: '2026-12-19T10:00:00.000Z',
      attempts: [{ source: 'horizon-orderbook', outcome: 'selected' as const }],
    },
    generatedAt: '2026-12-19T10:00:00.000Z',
    createdAt: '2026-12-19T10:00:00.000Z',
    expiresAt: '2026-12-19T10:00:30.000Z',
    status: 'valid' as const,
    usable: true,
    stale: false,
  };
}

describe('QuoteSnapshotController', () => {
  let service: {
    createSnapshot: jest.Mock;
    listSnapshots: jest.Mock;
    getSnapshot: jest.Mock;
  };
  let controller: QuoteSnapshotController;

  beforeEach(() => {
    service = {
      createSnapshot: jest.fn(async () => response()),
      listSnapshots: jest.fn(async () => [response()]),
      getSnapshot: jest.fn(async () => response()),
    };
    controller = new QuoteSnapshotController(service as any);
  });

  it('creates a snapshot scoped to the authenticated wallet', async () => {
    const req = { user: { id: 'user-1', walletAddress: 'G-WALLET-1' } } as any;
    const dto = {
      baseAsset: 'XLM',
      counterAsset: 'USDC',
      side: 'buy' as const,
      amount: 1,
      intentId: 'intent-1',
    };

    const result = await controller.create(req, dto);

    expect(service.createSnapshot).toHaveBeenCalledWith('G-WALLET-1', dto);
    expect(result.id).toBe('snap-1');
  });

  it('falls back to the user id when the token has no wallet address', async () => {
    const req = { user: { id: 'user-1' } } as any;

    await controller.list(req, 'intent-1');

    expect(service.listSnapshots).toHaveBeenCalledWith('user-1', 'intent-1');
  });

  it('lists snapshots for the authenticated wallet', async () => {
    const req = { user: { walletAddress: 'G-WALLET-1' } } as any;

    const result = await controller.list(req, undefined);

    expect(service.listSnapshots).toHaveBeenCalledWith('G-WALLET-1', undefined);
    expect(result).toHaveLength(1);
  });

  it('gets a single snapshot for the authenticated wallet', async () => {
    const req = { user: { walletAddress: 'G-WALLET-1' } } as any;

    const result = await controller.get(req, 'snap-1');

    expect(service.getSnapshot).toHaveBeenCalledWith('G-WALLET-1', 'snap-1');
    expect(result.status).toBe('valid');
  });

  it('rejects unauthenticated requests', async () => {
    const req = {} as any;
    const dto = {
      baseAsset: 'XLM',
      counterAsset: 'USDC',
      side: 'buy' as const,
      amount: 1,
    };

    await expect(controller.create(req, dto)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.list(req)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.get(req, 'snap-1')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(controller.create({ user: {} } as any, dto)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(service.createSnapshot).not.toHaveBeenCalled();
    expect(service.listSnapshots).not.toHaveBeenCalled();
    expect(service.getSnapshot).not.toHaveBeenCalled();
  });
});

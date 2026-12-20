import { ConfigService } from '@nestjs/config';
import { Injectable } from '@nestjs/common';

@Injectable()
export class StellarConfigService {
  constructor(private configService: ConfigService) {}

  get network(): string {
    return this.configService.get<string>('stellar.network') ?? 'testnet';
  }

  get horizonUrl(): string {
    return (
      this.configService.get<string>('stellar.horizonUrl') ??
      'https://horizon-testnet.stellar.org'
    );
  }

  /** Ordered Horizon endpoint candidates for health-aware failover (#1373). */
  get horizonUrls(): string[] {
    return (
      this.configService.get<string[]>('stellar.horizonUrls') ?? [this.horizonUrl]
    );
  }

  get sorobanRpcUrl(): string {
    return (
      this.configService.get<string>('stellar.sorobanRpcUrl') ??
      'https://soroban-testnet.stellar.org:443'
    );
  }

  get networkPassphrase(): string {
    return (
      this.configService.get<string>('stellar.networkPassphrase') ??
      'Test SDF Network ; September 2015'
    );
  }

  get apiTimeout(): number {
    return this.configService.get<number>('stellar.apiTimeout') ?? 30000;
  }

  get maxRetries(): number {
    return this.configService.get<number>('stellar.maxRetries') ?? 3;
  }

  get maxCallDepth(): number | undefined {
    return this.configService.get<number>('stellar.maxCallDepth') ?? 5;
  }

  get maxCallDepthViolationPolicy(): 'reject' | 'warn' | undefined {
    const policy = this.configService.get<string>('stellar.maxCallDepthViolationPolicy');
    if (policy === 'warn' || policy === 'reject') {
      return policy;
    }
    return 'reject';
  }

  /**
   * #1611 — Fee stats older than this (by source ledger close time) are
   * reported as `stale` by the fee estimator.
   */
  get feeStatsMaxAgeSeconds(): number {
    const raw = Number(this.configService.get<string | number>('STELLAR_FEE_STATS_MAX_AGE_SECONDS'));
    return Number.isFinite(raw) && raw > 0 ? raw : 60;
  }

  isTestnet(): boolean {
    return this.network === 'testnet';
  }

  isMainnet(): boolean {
    return this.network === 'public';
  }
}

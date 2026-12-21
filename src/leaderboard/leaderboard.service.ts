import { Injectable, Logger, Inject } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { Cron } from '@nestjs/schedule';
import {
  LeaderboardPeriod,
  LeaderboardQueryDto,
} from './dto/leaderboard-query.dto';
import { LeaderboardRepository } from './leaderboard.repository';
import {
  LeaderboardPeriodSnapshot,
  LeaderboardResponse,
  ProviderLeaderboardEntry,
  UserLeaderboardEntry,
} from './leaderboard.types';
import { AdjustScoreDto, ScoreAdjustmentQueryDto } from './dto/adjust-score.dto';
import { ScoreAdjustment } from './entities/score-adjustment.entity';

type LeaderboardSnapshot<T> = LeaderboardPeriodSnapshot<
  T extends ProviderLeaderboardEntry
    ? ProviderLeaderboardEntry
    : UserLeaderboardEntry
>;

@Injectable()
export class LeaderboardService {
  private readonly logger = new Logger(LeaderboardService.name);
  private readonly CACHE_TTL_SECONDS = 300; // 5 minutes
  private readonly CACHE_KEY_PREFIX = 'leaderboard';
  private readonly SNAPSHOT_KEY_PREFIX = 'leaderboard:snapshot';
  private readonly SNAPSHOT_TTL_SECONDS = 3600; // 1 hour
  private readonly DEFAULT_LIMIT = 20;
  private readonly DEFAULT_PAGE = 1;
  private readonly DEFAULT_MIN_ACTIVITY = 3;
  private readonly PERIODS = [
    LeaderboardPeriod.DAILY,
    LeaderboardPeriod.WEEKLY,
    LeaderboardPeriod.MONTHLY,
    LeaderboardPeriod.ALL_TIME,
  ];
  private refreshInProgress = false;

  constructor(
    @Inject(CACHE_MANAGER)
    private readonly cacheManager: Cache,
    private readonly leaderboardRepository: LeaderboardRepository,
  ) {}

  async getProviderLeaderboard(
    query: LeaderboardQueryDto,
  ): Promise<LeaderboardResponse<ProviderLeaderboardEntry>> {
    const period = query.period ?? LeaderboardPeriod.ALL_TIME;
    const limit = query.limit ?? this.DEFAULT_LIMIT;
    const page = query.page ?? this.DEFAULT_PAGE;
    const minActivity = query.minActivity ?? this.DEFAULT_MIN_ACTIVITY;

    const snapshot = await this.getSnapshot<ProviderLeaderboardEntry>(
      'providers',
      period,
      minActivity,
    );
    if (snapshot) {
      return this.paginateSnapshot(snapshot, period, limit, page);
    }

    const cacheKey = `${this.CACHE_KEY_PREFIX}:providers:${period}:${limit}:${page}:${minActivity}`;
    const cached = await this.cacheManager.get<
      LeaderboardResponse<ProviderLeaderboardEntry>
    >(cacheKey);
    if (cached) {
      return cached;
    }

    const leaderboard = await this.leaderboardRepository.aggregateProviderLeaderboard(
      period,
      limit,
      page,
      minActivity,
    );

    const response: LeaderboardResponse<ProviderLeaderboardEntry> = {
      leaderboard,
      period,
      cachedAt: new Date().toISOString(),
      page,
      limit,
      total: leaderboard.length,
    };

    await this.cacheManager.set(
      cacheKey,
      response,
      this.CACHE_TTL_SECONDS * 1000,
    );

    return response;
  }

  async getUserLeaderboard(
    query: LeaderboardQueryDto,
  ): Promise<LeaderboardResponse<UserLeaderboardEntry>> {
    const period = query.period ?? LeaderboardPeriod.ALL_TIME;
    const limit = query.limit ?? this.DEFAULT_LIMIT;
    const page = query.page ?? this.DEFAULT_PAGE;
    const minActivity = query.minActivity ?? this.DEFAULT_MIN_ACTIVITY;

    const snapshot = await this.getSnapshot<UserLeaderboardEntry>(
      'users',
      period,
      minActivity,
    );
    if (snapshot) {
      return this.paginateSnapshot(snapshot, period, limit, page);
    }

    const cacheKey = `${this.CACHE_KEY_PREFIX}:users:${period}:${limit}:${page}:${minActivity}`;
    const cached = await this.cacheManager.get<
      LeaderboardResponse<UserLeaderboardEntry>
    >(cacheKey);
    if (cached) {
      return cached;
    }

    const leaderboard = await this.leaderboardRepository.aggregateUserLeaderboard(
      period,
      limit,
      page,
      minActivity,
    );

    const response: LeaderboardResponse<UserLeaderboardEntry> = {
      leaderboard,
      period,
      cachedAt: new Date().toISOString(),
      page,
      limit,
      total: leaderboard.length,
    };

    await this.cacheManager.set(
      cacheKey,
      response,
      this.CACHE_TTL_SECONDS * 1000,
    );

    return response;
  }

  @Cron('*/10 * * * *')
  async refreshLeaderboardCache(): Promise<void> {
    if (this.refreshInProgress) {
      this.logger.log('Leaderboard refresh already in progress; skipping');
      return;
    }

    this.refreshInProgress = true;
    this.logger.log('Refreshing leaderboard snapshots...');

    try {
      for (const period of this.PERIODS) {
        try {
          await this.buildProviderSnapshot(period);
          await this.buildUserSnapshot(period);
          this.logger.log(`Refreshed leaderboard snapshots for period: ${period}`);
        } catch (error) {
          this.logger.error(
            `Failed to refresh leaderboard snapshots for period ${period}`,
            error,
          );
        }
      }
    } finally {
      this.refreshInProgress = false;
    }
  }

  private async buildProviderSnapshot(period: LeaderboardPeriod): Promise<void> {
    const entries = await this.leaderboardRepository.aggregateProviderLeaderboard(
      period,
      Number.MAX_SAFE_INTEGER,
      this.DEFAULT_PAGE,
      this.DEFAULT_MIN_ACTIVITY,
    );
    const snapshot: LeaderboardSnapshot<ProviderLeaderboardEntry> = {
      entries: this.sortDeterministically(entries),
      asOf: new Date().toISOString(),
      complete: true,
    };
    await this.cacheManager.set(
      this.snapshotKey('providers', period, this.DEFAULT_MIN_ACTIVITY),
      snapshot,
      this.SNAPSHOT_TTL_SECONDS * 1000,
    );
  }

  private async buildUserSnapshot(period: LeaderboardPeriod): Promise<void> {
    const entries = await this.leaderboardRepository.aggregateUserLeaderboard(
      period,
      Number.MAX_SAFE_INTEGER,
      this.DEFAULT_PAGE,
      this.DEFAULT_MIN_ACTIVITY,
    );
    const snapshot: LeaderboardSnapshot<UserLeaderboardEntry> = {
      entries: this.sortDeterministically(entries),
      asOf: new Date().toISOString(),
      complete: true,
    };
    await this.cacheManager.set(
      this.snapshotKey('users', period, this.DEFAULT_MIN_ACTIVITY),
      snapshot,
      this.SNAPSHOT_TTL_SECONDS * 1000,
    );
  }

  private async getSnapshot<T>(
    kind: 'providers' | 'users',
    period: LeaderboardPeriod,
    minActivity: number,
  ): Promise<LeaderboardSnapshot<T> | null> {
    const snapshot = await this.cacheManager.get<LeaderboardSnapshot<T>>(
      this.snapshotKey(kind, period, minActivity),
    );
    if (snapshot && snapshot.complete) {
      return snapshot;
    }
    return null;
  }

  private snapshotKey(
    kind: 'providers' | 'users',
    period: LeaderboardPeriod,
    minActivity: number,
  ): string {
    return `${this.SNAPSHOT_KEY_PREFIX}:${kind}:${period}:${minActivity}`;
  }

  private paginateSnapshot<T>(
    snapshot: LeaderboardSnapshot<T>,
    period: LeaderboardPeriod,
    limit: number,
    page: number,
  ): LeaderboardResponse<T> {
    const start = (page - 1) * limit;
    const leaderboard = snapshot.entries.slice(start, start + limit);
    return {
      leaderboard,
      period,
      cachedAt: snapshot.asOf,
      page,
      limit,
      total: snapshot.entries.length,
    };
  }

  private sortDeterministically<T extends { rank?: number; score?: number; id?: string }>(
    entries: T[],
  ): T[] {
    return [...entries].sort((a, b) => {
      const scoreDiff = (b.score ?? 0) - (a.score ?? 0);
      if (scoreDiff !== 0) {
        return scoreDiff;
      }
      const rankDiff = (a.rank ?? 0) - (b.rank ?? 0);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return (a.id ?? '').localeCompare(b.id ?? '');
    });
  }
}

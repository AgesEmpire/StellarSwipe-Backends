import { LeaderboardPeriod } from './dto/leaderboard-query.dto';

export interface ProviderLeaderboardEntry {
  rank: number;
  providerId: string;
  username: string | null;
  displayName: string | null;
  avatar: string | null;
  bio: string | null;
  winRate: number;
  totalPnl: number;
  signalCount: number;
  score: number;
}

export interface UserLeaderboardEntry {
  rank: number;
  userId: string;
  username: string | null;
  displayName: string | null;
  totalReturn: number;
  averageReturn: number;
  adoptionCount: number;
  successRate: number;
  score: number;
}

export type LeaderboardEntry = ProviderLeaderboardEntry | UserLeaderboardEntry;

export interface LeaderboardResponse<T extends LeaderboardEntry = LeaderboardEntry> {
  leaderboard: T[];
  period: LeaderboardPeriod;
  cachedAt: string;
  page: number;
  limit: number;
  total: number;
}

/**
 * Stable, persisted boundary for a completed leaderboard period.
 * Once generated for a completed period the snapshot is immutable, so
 * rankings do not shift on later requests (e.g. late-arriving events).
 */
export interface LeaderboardPeriodSnapshot<T extends LeaderboardEntry = LeaderboardEntry> {
  kind: 'providers' | 'users';
  period: LeaderboardPeriod;
  /** Inclusive start of the period window (ISO-8601). */
  periodStart: string;
  /** Exclusive end of the period window (ISO-8601). */
  periodEnd: string;
  /** Ranking inputs the snapshot was computed from. */
  rankingInputs: {
    minActivity: number;
    limit: number;
    page: number;
  };
  /** Timestamp the snapshot was generated (ISO-8601). */
  generatedAt: string;
  entries: T[];
  complete: boolean;
}

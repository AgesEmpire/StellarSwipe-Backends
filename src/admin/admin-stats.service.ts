import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Cache } from 'cache-manager';

export interface DailySignupDto {
    date: string;
    count: number;
}

export interface AdminStatsDto {
    totalUsers: number;
    activeUsers7d: number;
    totalMatches: number;
    totalMessages: number;
    dailySignups: DailySignupDto[];
}

const STATS_CACHE_KEY = 'admin:stats';
const STATS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

@Injectable()
export class AdminStatsService {
    private readonly logger = new Logger(AdminStatsService.name);

    constructor(
        @InjectDataSource()
        private readonly dataSource: DataSource,
        @Inject(CACHE_MANAGER)
        private readonly cacheManager: Cache,
    ) { }

    /**
     * Platform-wide aggregate metrics for the admin dashboard.
     * Cached for 5 minutes; cache failures fall through to the database.
     */
    async getStats(): Promise<AdminStatsDto> {
        try {
            const cached = await this.cacheManager.get<AdminStatsDto>(STATS_CACHE_KEY);
            if (cached) {
                return cached;
            }
        } catch (error) {
            this.logger.warn(`Admin stats cache read failed: ${(error as Error).message}`);
        }

        const stats = await this.computeStats();

        try {
            await this.cacheManager.set(STATS_CACHE_KEY, stats, STATS_CACHE_TTL_MS);
        } catch (error) {
            this.logger.warn(`Admin stats cache write failed: ${(error as Error).message}`);
        }

        return stats;
    }

    private async computeStats(): Promise<AdminStatsDto> {
        const [users, matches, messages, signups] = await Promise.all([
            this.dataSource.query(
                `SELECT
                    COUNT(*) AS "totalUsers",
                    COUNT(*) FILTER (WHERE "lastLoginAt" >= NOW() - INTERVAL '7 days') AS "activeUsers7d"
                 FROM "users"
                 WHERE "deletedAt" IS NULL`,
            ),
            this.dataSource.query(`SELECT COUNT(*) AS "count" FROM "matches"`),
            this.dataSource.query(`SELECT COUNT(*) AS "count" FROM "messages"`),
            this.dataSource.query(
                `SELECT
                    TO_CHAR(d.day, 'YYYY-MM-DD') AS "date",
                    COALESCE(s.count, 0) AS "count"
                 FROM generate_series(
                        CURRENT_DATE - INTERVAL '29 days',
                        CURRENT_DATE,
                        INTERVAL '1 day'
                      ) AS d(day)
                 LEFT JOIN (
                    SELECT DATE("createdAt") AS day, COUNT(*) AS count
                    FROM "users"
                    WHERE "deletedAt" IS NULL
                      AND "createdAt" >= CURRENT_DATE - INTERVAL '29 days'
                    GROUP BY DATE("createdAt")
                 ) s ON s.day = d.day::date
                 ORDER BY d.day ASC`,
            ),
        ]);

        return {
            totalUsers: Number(users[0].totalUsers),
            activeUsers7d: Number(users[0].activeUsers7d),
            totalMatches: Number(matches[0].count),
            totalMessages: Number(messages[0].count),
            dailySignups: signups.map((row: { date: string; count: string | number }) => ({
                date: row.date,
                count: Number(row.count),
            })),
        };
    }
}

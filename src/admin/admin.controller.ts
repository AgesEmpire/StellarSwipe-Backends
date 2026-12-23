import { Controller, Get, Put, Delete, Param, Query, Body, UseGuards, Request, Post, Patch, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { AdminManagementService } from './admin.service';
import { UserManagementQueryDto, SuspendUserDto } from './dto/user-management.dto';
import { SignalModerationQueryDto, RemoveSignalDto } from './dto/signal-moderation.dto';
import { AdjustBalanceDto } from './balance/adjust-balance.dto';
import { AdminAnalyticsService } from './analytics/admin-analytics.service';
import { AdminStatsService } from './admin-stats.service';
import { AnalyticsQueryDto } from './analytics/dto/analytics-query.dto';
import { Audit } from '../audit-log/interceptors/audit-logging.interceptor';
import { AuditAction } from '../audit-log/entities/audit-log.entity';
import { FeatureFlagGuard } from '../feature-flags/guards/feature-flag.guard';
import { RequireFlag } from '../feature-flags/decorators/require-flag.decorator';

// import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
// import { RolesGuard } from '../common/guards/roles.guard';
// import { Roles } from '../common/decorators/roles.decorator';
// import { UserRole } from '../users/enums/user-role.enum';
import { TracingService } from '../tracing/tracing.service';
import { PriorityQueueService } from '../queue/priority-queue.service';
import { AchievementPreviewService } from './achievement-preview.service';
import { PreviewAchievementEligibilityDto } from './dto/achievement-preview.dto';

@ApiTags('Admin Management')
@ApiBearerAuth()
// @UseGuards(JwtAuthGuard, AdminRoleGuard)
@Controller('admin')
export class AdminController {
    constructor(
        private readonly adminService: AdminManagementService,
        private readonly analyticsService: AdminAnalyticsService,
        private readonly tracingService: TracingService,
        private readonly priorityQueueService: PriorityQueueService,
        private readonly achievementPreviewService: AchievementPreviewService,
        private readonly adminStatsService: AdminStatsService,
    ) { }

    // --- USER MANAGEMENT ---

    @Get('users')
    @ApiOperation({ summary: 'List users with filters' })
    async getUsers(@Query() query: UserManagementQueryDto) {
        return this.adminService.getUsers(query);
    }

    @Get('users/:id')
    @ApiOperation({ summary: 'View user details' })
    @ApiParam({ name: 'id', description: 'User ID' })
    async getUserDetails(@Param('id') id: string) {
        return this.adminService.getUserById(id);
    }

    @Patch('users/:id/ban')
    @ApiOperation({ summary: 'Toggle a user\'s banned status (banned users cannot authenticate)' })
    @ApiParam({ name: 'id', description: 'User ID' })
    async toggleUserBan(@Request() req: any, @Param('id') id: string) {
        return this.adminService.toggleUserBan(req.user.id, id);
    }

    @Put('users/:id/suspend')
    @UseGuards(FeatureFlagGuard)
    @RequireFlag('admin.user-suspension')
    @Audit({ action: AuditAction.USER_SUSPENDED, resource: 'User', getResourceId: (req) => req.params.id })
    @ApiOperation({ summary: 'Suspend a user account' })
    @ApiParam({ name: 'id', description: 'User ID' })
    async suspendUser(
        @Request() req: any,
        @Param('id') id: string,
        @Body() dto: SuspendUserDto
    ) {
        // In real app, `adminId` comes from `req.user.id` when JwtAuthGuard is active
        const adminId = req.user?.id || 'system-admin-id';
        return this.adminService.suspendUser(adminId, id, dto);
    }

    @Put('users/:id/unsuspend')
    @Audit({ action: AuditAction.USER_REINSTATED, resource: 'User', getResourceId: (req) => req.params.id })
    @ApiOperation({ summary: 'Unsuspend a user account' })
    @ApiParam({ name: 'id', description: 'User ID' })
    async unsuspendUser(
        @Request() req: any,
        @Param('id') id: string
    ) {
        const adminId = req.user?.id || 'system-admin-id';
        return this.adminService.unsuspendUser(adminId, id);
    }

    @Post('balances/adjust')
    @ApiOperation({ summary: 'Manually adjust an account balance (reason required, fully audited)' })
    async adjustBalance(@Request() req: any, @Body() dto: AdjustBalanceDto) {
        const adminId = req.user?.id || 'system-admin-id';
        return this.adminService.adjustBalance(adminId, dto);
    }

    // --- ACHIEVEMENT ELIGIBILITY PREVIEW (read-only) ---

    @Post('achievements/preview/:userId')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary:
            'Preview achievement eligibility for a user under a proposed rule (no awards granted)',
    })
    @ApiParam({ name: 'userId', description: 'User ID' })
    async previewAchievementEligibility(
        @Param('userId') userId: string,
        @Body() dto: PreviewAchievementEligibilityDto,
    ) {
        return this.achievementPreviewService.preview(userId, dto.rule);
    }

    // --- SIGNAL MODERATION ---

    @Get('signals/flagged')
    @ApiOperation({ summary: 'Get flagged or reported signals' })
    async getFlaggedSignals(@Query() query: SignalModerationQueryDto) {
        return this.adminService.getFlaggedSignals(query);
    }

    @Delete('signals/:id')
    @Audit({ action: AuditAction.SIGNAL_DELETED, resource: 'Signal', getResourceId: (req) => req.params.id })
    @ApiOperation({ summary: 'Remove a malicious or inappropriate signal' })
    @ApiParam({ name: 'id', description: 'Signal ID' })
    async removeSignal(
        @Request() req: any,
        @Param('id') id: string,
        @Body() dto: RemoveSignalDto
    ) {
        const adminId = req.user?.id || 'system-admin-id';
        return this.adminService.removeSignal(adminId, id, dto);
    }

    // --- CONTENT MODERATION QUEUE (Reports) ---

    @Get('reports')
    @ApiOperation({ summary: 'List user reports for moderation review' })
    async getReports(@Query() query: any) {
        return this.adminService.getReports(query);
    }

    @Patch('reports/:id')
    @ApiOperation({ summary: 'Update a report status (reviewed, actioned, dismissed)' })
    @ApiParam({ name: 'id', description: 'Report ID' })
    async updateReport(
        @Request() req: any,
        @Param('id') id: string,
        @Body() dto: any
    ) {
        const adminId = req.user?.id || 'system-admin-id';
        return this.adminService.updateReport(adminId, id, dto);
    }

    // --- ANALYTICS DASHBOARD (Delegated to Analytics Module) ---

    @Get('analytics')
    @ApiOperation({ summary: 'Get platform analytics overview' })
    async getAnalyticsDashboard(@Query() query: AnalyticsQueryDto) {
        return this.analyticsService.getOverview(query);
    }

    @Get('stats')
    @ApiOperation({ summary: 'Get platform aggregate stats (users, matches, messages, 30-day signups); cached 5 min' })
    async getStats() {
        return this.adminStatsService.getStats();
    }
    // --- QUEUE STATS (Priority Tiers) ---

    @Get('queues/stats')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Get queue depth, active job count, and average wait time per priority tier' })
    async getQueueStats() {
        return this.priorityQueueService.getAdminQueueStats();
    }

    @Post('tracing/sample-rate')
    @ApiOperation({ summary: 'Adjust distributed tracing sampling rate' })
    updateTracingSampleRate(@Body('sampleRate') sampleRate: number) {
        return this.tracingService.setSamplingRate(Number(sampleRate));
    }
}

import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AdminRoleGuard } from '../admin/guards/admin-role.guard';
import { AuditService, AuditLogPage } from './audit.service';
import { AuditQueryDto } from './dto/audit-query.dto';

/**
 * Admin-only, read-only audit log endpoint.
 * No create/update/delete routes are exposed — audit entries are immutable via the API.
 */
@ApiTags('Admin - Audit Logs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminRoleGuard)
@Controller('admin/audit-logs')
export class AdminAuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Paginated audit logs, filterable by userId and action' })
  list(@Query() dto: AuditQueryDto): Promise<AuditLogPage> {
    return this.auditService.query(dto);
  }
}

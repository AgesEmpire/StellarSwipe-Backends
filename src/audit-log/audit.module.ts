import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditLog } from './entities/audit-log.entity';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { AdminAuditController } from './admin-audit.controller';
import { AuditLoggingInterceptor } from './interceptors/audit-logging.interceptor';
import { ComplianceAuditLogger } from './compliance-audit.logger';
import { AuditEventListener } from './audit-event.listener';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([AuditLog]),
    ScheduleModule.forRoot(),
  ],
  controllers: [AuditController, AdminAuditController],
  providers: [AuditService, AuditLoggingInterceptor, ComplianceAuditLogger, AuditEventListener],
  exports: [AuditService, AuditLoggingInterceptor, ComplianceAuditLogger],
})
export class AuditModule {}

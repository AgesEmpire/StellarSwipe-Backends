import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditLog } from './audit-log.entity';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { AdminAuditController } from './admin-audit.controller';
import { AuditLoggingInterceptor } from './audit-logging.interceptor';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([AuditLog]),
    ScheduleModule.forRoot(),
  ],
  controllers: [AuditController, AdminAuditController],
  providers: [AuditService, AuditLoggingInterceptor],
  exports: [AuditService, AuditLoggingInterceptor],
})
export class AuditModule {}

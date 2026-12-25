import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { BulkExport } from './entities/bulk-export.entity';
import { Trade } from '../trades/entities/trade.entity';
import { TaxReconciliationService } from './tax-reconciliation.service';
import { ExportsService, EXPORT_QUEUE } from './exports.service';
import { ExportsController } from './exports.controller';
import { ExportProcessor } from './export.processor';
import { JobsModule } from '../jobs/jobs.module';
import { UserDataExportService } from './user-data-export.service';
import { UserDataExportController } from './user-data-export.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([BulkExport, Trade]),
    BullModule.registerQueue({ name: EXPORT_QUEUE }),
    JobsModule,
  ],
  controllers: [ExportsController, UserDataExportController],
  providers: [
    ExportsService,
    ExportProcessor,
    TaxReconciliationService,
    UserDataExportService,
  ],
  exports: [ExportsService],
})
export class ExportsModule {}

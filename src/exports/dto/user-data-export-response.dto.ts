import { ExportStatus } from '../entities/bulk-export.entity';

export class UserDataExportResponseDto {
  id!: string;
  status!: ExportStatus;
  /** ISO-8601 timestamp when the export was queued. */
  createdAt!: Date;
  /** Present only once the export completes — a signed S3 URL valid for 24 hours. */
  downloadUrl?: string;
  /** ISO-8601 timestamp when the signed URL expires (24 h after completion). */
  urlExpiresAt?: Date;
}

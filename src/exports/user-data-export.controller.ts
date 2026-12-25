import {
  Controller,
  Post,
  UseGuards,
  Request,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UserDataExportService } from './user-data-export.service';
import { UserDataExportResponseDto } from './dto/user-data-export-response.dto';
import { ExportStatus } from './entities/bulk-export.entity';

@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@ApiTags('users')
@Controller('users/me')
export class UserDataExportController {
  constructor(
    private readonly userDataExportService: UserDataExportService,
  ) {}

  /**
   * POST /users/me/export
   *
   * Queues a GDPR data export for the authenticated user. Returns 202 Accepted
   * immediately. When the job completes the user receives an email with a
   * signed S3 download link valid for 24 hours.
   */
  @Post('export')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a GDPR data export',
    description:
      'Queues a job to compile all user data (profile, swipes, matches, messages) ' +
      'into a JSON file. Returns 202 immediately. A download link is emailed when ready.',
  })
  @ApiResponse({
    status: 202,
    description: 'Export job queued successfully',
    type: UserDataExportResponseDto,
  })
  async requestExport(
    @Request() req: { user: { id: string } },
  ): Promise<UserDataExportResponseDto> {
    const exported = await this.userDataExportService.queueUserDataExport(
      req.user.id,
    );
    return {
      id: exported.id,
      status: exported.status as ExportStatus,
      createdAt: exported.createdAt,
      downloadUrl: exported.downloadUrl,
      urlExpiresAt: exported.urlExpiresAt,
    };
  }
}

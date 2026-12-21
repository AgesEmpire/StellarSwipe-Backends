import {
  Controller,
  Post,
  Get,
  Delete,
  Body,
  Param,
  UseGuards,
  Request,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiKeysService } from './api-keys.service';
import {
  CreateApiKeyDto,
  PreviewApiKeyScopesDto,
} from './dto/create-api-key.dto';
import {
  ApiKeyResponseDto,
  ApiKeyScopeDecisionDto,
  ApiKeyUsageDto,
} from './dto/api-key-usage.dto';
import { Audit } from '../audit-log/interceptors/audit-logging.interceptor';
import { AuditAction } from '../audit-log/entities/audit-log.entity';
import { ExternalIntegrationThrottlerGuard } from '../common/guards/external-integration-throttler.guard';
import { getCurrentTenantIdOrNull } from '../tenancy/tenant-context';

@ApiTags('api-keys')
@Controller('api-keys')
@UseGuards(ExternalIntegrationThrottlerGuard)
@Throttle({ default: { limit: 30, ttl: 60000 } })
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  @Post()
  @Audit({ action: AuditAction.API_KEY_CREATED, resource: 'api-key' })
  async create(
    @Request() req: any,
    @Body() dto: CreateApiKeyDto,
  ): Promise<ApiKeyResponseDto> {
    if (!req.user?.emailVerified) {
      throw new ForbiddenException(
        'A verified email is required to create an API key',
      );
    }
    return this.apiKeysService.create(req.userId, dto);
  }

  @Post('preview-scopes')
  async previewScopes(
    @Request() req: any,
    @Body() dto: PreviewApiKeyScopesDto,
  ): Promise<ApiKeyScopeDecisionDto[]> {
    return this.apiKeysService.previewScopes(
      req.userId,
      dto.scopes,
      getCurrentTenantIdOrNull(),
    );
  }

  @Get()
  async list(@Request() req: any): Promise<ApiKeyMetadataDto[]> {
    return this.apiKeysService.list(req.userId);
  }

  @Get('usage')
  async getUsage(@Request() req: any): Promise<ApiKeyUsageDto[]> {
    return this.apiKeysService.getUsage(req.userId);
  }

  @Post(':id/rotate')
  @Audit({ action: AuditAction.API_KEY_ROTATED, resource: 'api-key', getResourceId: (req) => req.params.id })
  async rotate(
    @Request() req: any,
    @Param('id') id: string,
    @Body('overlapMs') overlapMs?: number,
  ): Promise<ApiKeyResponseDto> {
    return this.apiKeysService.rotate(req.userId, id, overlapMs);
  }

  @Delete(':id')
  @Audit({ action: AuditAction.API_KEY_REVOKED, resource: 'api-key', getResourceId: (req) => req.params.id })
  async revoke(@Request() req: any, @Param('id') id: string): Promise<void> {
    return this.apiKeysService.revoke(req.userId, id);
  }
}

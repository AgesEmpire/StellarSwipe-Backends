import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ReportUserDto } from './dto/report-user.dto';
import { UserModerationService } from './user-moderation.service';

@ApiTags('discovery')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users')
export class UserModerationController {
  constructor(private readonly userModerationService: UserModerationService) {}

  @Post(':id/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Block a user; neither of you will see the other in discovery',
  })
  @ApiParam({ name: 'id', description: 'UUID of the user to block' })
  @ApiResponse({ status: 204, description: 'User blocked (repeat calls are no-ops)' })
  @ApiResponse({ status: 400, description: 'Cannot block yourself' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async block(
    @Request() req: { user: { id: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.userModerationService.block(req.user.id, id);
  }

  @Post(':id/report')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Report a user for moderation review' })
  @ApiParam({ name: 'id', description: 'UUID of the user to report' })
  @ApiResponse({ status: 201, description: 'Report recorded' })
  @ApiResponse({ status: 400, description: 'Invalid reason, or reporting yourself' })
  @ApiResponse({ status: 404, description: 'User not found' })
  async report(
    @Request() req: { user: { id: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReportUserDto,
  ): Promise<{ id: string }> {
    const report = await this.userModerationService.report(req.user.id, id, dto.reason);
    return { id: report.id };
  }
}

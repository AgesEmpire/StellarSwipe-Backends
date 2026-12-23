import {
  Body,
  Controller,
  Get,
  Patch,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PreferencesService, TypePreferencesResponse } from './preferences.service';
import {
  TypePreferencesDto,
  UpdateTypePreferencesDto,
} from './dto/type-preferences.dto';

@ApiTags('notification-preferences')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users/me/notification-preferences')
export class UserNotificationPreferencesController {
  constructor(private readonly preferencesService: PreferencesService) {}

  @Get()
  @ApiOperation({ summary: "Get the current user's notification type preferences" })
  @ApiResponse({ status: 200, type: TypePreferencesDto })
  getMine(@Request() req: { user: { id: string } }): Promise<TypePreferencesResponse> {
    return this.preferencesService.getTypePreferences(req.user.id);
  }

  @Patch()
  @ApiOperation({ summary: "Update the current user's notification type preferences" })
  @ApiResponse({ status: 200, type: TypePreferencesDto })
  updateMine(
    @Request() req: { user: { id: string } },
    @Body() dto: UpdateTypePreferencesDto,
  ): Promise<TypePreferencesResponse> {
    return this.preferencesService.updateTypePreferences(req.user.id, dto);
  }
}

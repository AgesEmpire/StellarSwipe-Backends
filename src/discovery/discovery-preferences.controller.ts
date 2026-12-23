import { Body, Controller, Get, Patch, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UpdateDiscoveryPreferencesDto } from './dto/update-discovery-preferences.dto';
import {
  DiscoveryPreferences,
  DiscoveryPreferencesService,
} from './discovery-preferences.service';

@ApiTags('discovery')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users/me/preferences')
export class DiscoveryPreferencesController {
  constructor(private readonly discoveryPreferencesService: DiscoveryPreferencesService) {}

  @Get()
  @ApiOperation({ summary: "Get the current user's discovery preferences" })
  getMine(@Request() req: { user: { id: string } }): Promise<DiscoveryPreferences> {
    return this.discoveryPreferencesService.getPreferences(req.user.id);
  }

  @Patch()
  @ApiOperation({ summary: "Update the current user's discovery preferences" })
  updateMine(
    @Request() req: { user: { id: string } },
    @Body() dto: UpdateDiscoveryPreferencesDto,
  ): Promise<DiscoveryPreferences> {
    return this.discoveryPreferencesService.updatePreferences(req.user.id, dto);
  }
}

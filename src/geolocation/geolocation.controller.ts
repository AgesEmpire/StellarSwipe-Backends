import {
  Body,
  Controller,
  Get,
  Patch,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DiscoveryQueryDto } from './dto/discovery-query.dto';
import { UpdateLocationDto } from './dto/update-location.dto';
import { DiscoveryCandidate, GeolocationService } from './geolocation.service';

@ApiTags('Discovery')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class GeolocationController {
  constructor(private readonly geolocationService: GeolocationService) {}

  @Patch('users/me/location')
  @ApiOperation({ summary: "Update the current user's location" })
  updateLocation(
    @Request() req: { user: { id: string } },
    @Body() dto: UpdateLocationDto,
  ): Promise<UpdateLocationDto> {
    return this.geolocationService.updateLocation(req.user.id, dto);
  }

  @Get('discovery')
  @ApiOperation({ summary: 'List nearby users within maxDistance kilometers' })
  discover(
    @Request() req: { user: { id: string } },
    @Query() query: DiscoveryQueryDto,
  ): Promise<DiscoveryCandidate[]> {
    return this.geolocationService.findCandidates(req.user.id, query);
  }
}

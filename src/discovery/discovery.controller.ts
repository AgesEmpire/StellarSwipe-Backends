import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CursorPage } from '../common/pagination/cursor-pagination.dto';
import { DiscoveryCard, DiscoveryCardsService } from './discovery-cards.service';
import { DiscoveryCardsQueryDto } from './dto/discovery-cards-query.dto';

@ApiTags('discovery')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('discovery')
export class DiscoveryController {
  constructor(private readonly discoveryCardsService: DiscoveryCardsService) {}

  @Get('cards')
  @ApiOperation({
    summary: 'List candidate profiles the current user has not swiped yet',
  })
  @ApiResponse({ status: 200, description: 'Cursor-paginated candidate profiles' })
  @ApiResponse({ status: 400, description: 'Invalid filter or pagination parameters' })
  async getCards(
    @Request() req: { user: { id: string } },
    @Query() query: DiscoveryCardsQueryDto,
  ): Promise<CursorPage<DiscoveryCard>> {
    return this.discoveryCardsService.getCards(req.user.id, query);
  }
}

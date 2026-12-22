import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CursorPage, CursorPaginationDto } from '../common/pagination';
import { MatchResponseDto } from './dto/match-response.dto';
import { MatchesService } from './matches.service';

@ApiTags('Matches')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('matches')
export class MatchesController {
  constructor(private readonly matchesService: MatchesService) {}

  @Get()
  @ApiOperation({
    summary:
      'List matches of the current user, newest first (cursor-paginated)',
  })
  @ApiResponse({ status: 200, description: 'Page of matches' })
  @ApiResponse({ status: 400, description: 'Invalid pagination parameters' })
  async findAll(
    @Request() req: { user: { id: string } },
    @Query() query: CursorPaginationDto,
  ): Promise<CursorPage<MatchResponseDto>> {
    return this.matchesService.findAll(req.user.id, query);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unmatch: archive the match and notify both users' })
  unmatch(
    @Request() req: { user: { id: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.matchesService.unmatch(id, req.user.id);
  }
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get one of the current user\'s matches' })
  @ApiParam({ name: 'id', description: 'UUID of the match' })
  @ApiResponse({ status: 200, type: MatchResponseDto })
  @ApiResponse({ status: 404, description: 'Match not found' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: { user: { id: string } },
  ): Promise<MatchResponseDto> {
    return this.matchesService.findOne(id, req.user.id);
  }
}

import { Body, Controller, HttpCode, HttpStatus, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { SwipeResult, SwipesService, UndoSwipeResult } from './swipes.service';

@ApiTags('Swipes')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('swipes')
export class SwipesController {
  constructor(private readonly swipesService: SwipesService) {}

  @Post()
  @ApiOperation({ summary: 'Like, super like or dislike another user' })
  @ApiResponse({ status: 201, description: 'Swipe recorded; `matched` is true on a mutual like' })
  @ApiResponse({ status: 400, description: 'Invalid payload or swiping on yourself' })
  @ApiResponse({ status: 404, description: 'Target user not found' })
  @ApiResponse({ status: 409, description: 'Target was already swiped on' })
  @ApiResponse({
    status: 429,
    description: 'Daily super like limit reached; `resetAt` is when the limit resets (midnight UTC)',
  })
  async create(
    @Body() dto: CreateSwipeDto,
    @Request() req: { user: { id: string } },
  ): Promise<SwipeResult> {
    return this.swipesService.create(req.user.id, dto);
  }

  @Post('undo')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Undo your most recent swipe (once per session, not after a match)' })
  @ApiResponse({ status: 200, description: 'Most recent swipe deleted' })
  @ApiResponse({ status: 403, description: 'Undo already used in this session, or no session' })
  @ApiResponse({ status: 404, description: 'No swipe to undo' })
  @ApiResponse({ status: 409, description: 'The swipe resulted in a match' })
  async undo(
    @Request() req: { user: { id: string; sessionId?: string } },
  ): Promise<UndoSwipeResult> {
    return this.swipesService.undoLast(req.user.id, req.user.sessionId);
  }
}

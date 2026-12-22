import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Match } from './entities/match.entity';
import { Controller, Get, Param, ParseUUIDPipe, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MatchResponseDto } from './dto/match-response.dto';
import { MatchesService } from './matches.service';

@ApiTags('Matches')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('matches')
export class MatchesController {
  constructor(private readonly matchesService: MatchesService) {}

  @Get()
  @ApiOperation({ summary: "List the current user's active matches" })
  findAll(@Request() req: { user: { id: string } }): Promise<Match[]> {
    return this.matchesService.findActive(req.user.id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unmatch: archive the match and notify both users' })
  unmatch(
    @Request() req: { user: { id: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.matchesService.unmatch(id, req.user.id);
  @ApiOperation({ summary: 'List all matches of the current user, newest first' })
  @ApiResponse({ status: 200, type: [MatchResponseDto] })
  async findAll(@Request() req: { user: { id: string } }): Promise<MatchResponseDto[]> {
    return this.matchesService.findAll(req.user.id);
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

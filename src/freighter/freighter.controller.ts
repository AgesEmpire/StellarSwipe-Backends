import {
  Controller,
  Post,
  Body,
  Delete,
  Query,
  UseGuards,
  Request,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AUTH_THROTTLE } from '../common/decorators/rate-limit.decorator';
import { FreighterService } from './freighter.service';
import {
  FreighterChallengeDto,
  FreighterVerifyDto,
  FreighterActionDto,
} from './dto/freighter.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiTags('auth')
@Controller('auth/freighter')
@Throttle(AUTH_THROTTLE)
export class FreighterController {
  constructor(private readonly freighterService: FreighterService) {}

  @Post('challenge')
  issueChallenge(@Body() dto: FreighterChallengeDto) {
    return this.freighterService.issueChallenge(dto);
  }

  @Post('verify')
  verify(@Body() dto: FreighterVerifyDto, @Request() req: any) {
    return this.freighterService.verifyAndCreateSession(dto, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('validate-action')
  validateAction(@Body() dto: FreighterActionDto) {
    return this.freighterService.validateSensitiveAction(dto);
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Delete('session')
  revokeSession(@Query('sessionId') sessionId: string) {
    return this.freighterService.revokeSession(sessionId);
  }
}

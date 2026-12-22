import {
  Body,
  Controller,
  Get,
  Patch,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UpdateInterestsDto } from './dto/update-interests.dto';
import { Interest } from './entities/interest.entity';
import { InterestsService } from './interests.service';

@ApiTags('Interests')
@Controller()
export class InterestsController {
  constructor(private readonly interestsService: InterestsService) {}

  @Get('interests')
  @ApiOperation({ summary: 'List all available interest tags' })
  findAll(): Promise<Interest[]> {
    return this.interestsService.findAll();
  }

  @Patch('users/me/interests')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Replace the current user's interests (max 10)" })
  updateMine(
    @Request() req: { user: { id: string } },
    @Body() dto: UpdateInterestsDto,
  ): Promise<Interest[]> {
    return this.interestsService.updateUserInterests(
      req.user.id,
      dto.interestIds,
    );
  }
}

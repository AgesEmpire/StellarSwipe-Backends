import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OutboxService } from './outbox.service';

@ApiTags('admin')
@Controller('admin/outbox')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
export class OutboxController {
  constructor(private readonly outbox: OutboxService) {}

  @Get('stats')
  stats() {
    return this.outbox.stats();
  }

  @Post('replay')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
      },
    },
  })
  async replay(@Body() body: { ids?: string[] }) {
    return { requeued: await this.outbox.replay(body?.ids) };
  }
}

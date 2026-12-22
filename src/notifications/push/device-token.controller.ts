import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { PushService } from './push.service';
import { RegisterDeviceTokenDto } from './register-device-token.dto';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users/me/device-token')
export class DeviceTokenController {
  constructor(private readonly pushService: PushService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Store or update a device token for push notifications',
  })
  @ApiResponse({ status: 204, description: 'Device token stored' })
  @ApiResponse({ status: 400, description: 'Invalid token or platform' })
  async register(
    @Body() dto: RegisterDeviceTokenDto,
    @Request() req: { user: { id: string } },
  ): Promise<void> {
    await this.pushService.registerToken(req.user.id, dto);
  }
}

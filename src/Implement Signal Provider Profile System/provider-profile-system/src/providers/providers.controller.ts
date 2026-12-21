import { Controller, Get, Put, Body, Param, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ProvidersService } from './providers.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { AuthGuard } from '../common/guards/auth.guard';

@ApiTags('providers')
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providersService: ProvidersService) {}

  @Get(':walletAddress')
  async getProviderProfile(@Param('walletAddress') walletAddress: string) {
    return this.providersService.getProfile(walletAddress);
  }

  @Put('profile')
  @ApiBearerAuth()
  @UseGuards(AuthGuard)
  async updateProviderProfile(@Body() updateProfileDto: UpdateProfileDto) {
    return this.providersService.updateProfile(updateProfileDto);
  }
}
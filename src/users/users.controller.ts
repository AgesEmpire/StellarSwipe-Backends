import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Req,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileDto } from './dto/user-profile.dto';
import { User } from './entities/user.entity';
import { UserPreference } from './entities/user-preference.entity';

@Controller('users')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class UsersController {
    constructor(private readonly usersService: UsersService) { }

    /**
     * Get the authenticated user's own profile
     */
    @Get('me')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: "Get the authenticated user's profile" })
    @ApiResponse({ status: 200, type: UserProfileDto })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    async getMe(@Req() req: { user: { id: string } }): Promise<UserProfileDto> {
        return UserProfileDto.from(await this.usersService.findById(req.user.id));
    }

    /**
     * Update the authenticated user's own profile
     */
    @Patch('me')
    @UseGuards(JwtAuthGuard)
    @ApiBearerAuth()
    @ApiOperation({ summary: "Update the authenticated user's name, bio or avatar" })
    @ApiResponse({ status: 200, type: UserProfileDto })
    @ApiResponse({ status: 400, description: 'Invalid profile fields' })
    @ApiResponse({ status: 401, description: 'Authentication required' })
    async updateMe(
        @Req() req: { user: { id: string } },
        @Body() { name, bio, avatarUrl }: UpdateProfileDto,
    ): Promise<UserProfileDto> {
        const user = await this.usersService.update(req.user.id, {
            displayName: name,
            bio,
            avatarUrl,
        });
        return UserProfileDto.from(user);
    }

    /**
     * Create a new user with wallet address
     * Handles reconnecting users with same wallet by returning existing user
     */
    @Post()
    @HttpCode(HttpStatus.CREATED)
    async createUser(@Body() createUserDto: CreateUserDto): Promise<User> {
        return this.usersService.createUser(createUserDto);
    }

    /**
     * Get user by wallet address
     */
    @Get('wallet/:walletAddress')
    async findByWalletAddress(
        @Param('walletAddress') walletAddress: string,
    ): Promise<User> {
        return this.usersService.findByWalletAddress(walletAddress);
    }

    /**
     * Find or create user by wallet address
     * Useful for wallet connection flow
     */
    @Post('connect')
    @HttpCode(HttpStatus.OK)
    async connectWallet(
        @Body() createUserDto: CreateUserDto,
    ): Promise<User> {
        return this.usersService.findOrCreateByWalletAddress(
            createUserDto.walletAddress,
        );
    }

    /**
     * Get user preferences
     */
    @Get('wallet/:walletAddress/preferences')
    async getPreferences(
        @Param('walletAddress') walletAddress: string,
    ): Promise<UserPreference> {
        return this.usersService.getPreferences(walletAddress);
    }

    /**
     * Update user preferences
     */
    @Patch('wallet/:walletAddress/preferences')
    async updatePreferences(
        @Param('walletAddress') walletAddress: string,
        @Body() updatePreferenceDto: UpdatePreferenceDto,
    ): Promise<UserPreference> {
        return this.usersService.updatePreferences(walletAddress, updatePreferenceDto);
    }

    /**
     * Soft delete user account
     */
    @Delete('wallet/:walletAddress')
    @HttpCode(HttpStatus.NO_CONTENT)
    async deleteUser(
        @Param('walletAddress') walletAddress: string,
    ): Promise<void> {
        return this.usersService.softDelete(walletAddress);
    }

    /**
     * Restore a soft-deleted user account
     */
    @Post('wallet/:walletAddress/restore')
    @HttpCode(HttpStatus.OK)
    async restoreUser(
        @Param('walletAddress') walletAddress: string,
    ): Promise<User> {
        return this.usersService.restore(walletAddress);
    }
}

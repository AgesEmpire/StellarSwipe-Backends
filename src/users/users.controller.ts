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
    Request,
    UploadedFile,
    UseGuards,
    UseInterceptors,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { AvatarFile, AvatarService, MAX_AVATAR_SIZE_BYTES } from './avatar/avatar.service';
import { AvatarSizeLimitInterceptor } from './avatar/avatar-size-limit.interceptor';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileDto } from './dto/user-profile.dto';
import { User } from './entities/user.entity';
import { UserPreference } from './entities/user-preference.entity';

@ApiTags('users')
@Controller('users')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class UsersController {
    constructor(
        private readonly usersService: UsersService,
        private readonly avatarService: AvatarService,
    ) { }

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
     * Upload an avatar image for the authenticated user
     */
    @Post('me/avatar')
    @HttpCode(HttpStatus.OK)
    @UseGuards(JwtAuthGuard)
    @UseInterceptors(
        // Must stay first: it wraps FileInterceptor to turn its 413 into a 400.
        AvatarSizeLimitInterceptor,
        FileInterceptor('file', { limits: { fileSize: MAX_AVATAR_SIZE_BYTES, files: 1 } }),
    )
    @ApiBearerAuth()
    @ApiOperation({ summary: 'Upload an avatar image (JPEG or PNG, max 5MB)' })
    @ApiConsumes('multipart/form-data')
    @ApiBody({
        schema: {
            type: 'object',
            required: ['file'],
            properties: { file: { type: 'string', format: 'binary' } },
        },
    })
    @ApiResponse({ status: 200, description: 'Avatar stored; returns the new avatarUrl' })
    @ApiResponse({ status: 400, description: 'Missing file, unsupported type or file too large' })
    async uploadAvatar(
        @UploadedFile() file: AvatarFile,
        @Request() req: { user: { id: string } },
    ): Promise<{ avatarUrl: string }> {
        return this.avatarService.upload(req.user.id, file);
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

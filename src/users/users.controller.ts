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
    UnauthorizedException,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from '@nestjs/common';
import { Request } from 'express';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdatePreferenceDto } from './dto/update-preference.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { User } from './entities/user.entity';
import { UserPreference } from './entities/user-preference.entity';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@Controller('users')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class UsersController {
    constructor(private readonly usersService: UsersService) { }

    private getAuthUserId(req: Request): string {
        const user = (req as any)?.user;
        const userId = user?.id ?? user?.userId;
        if (!userId) {
            throw new UnauthorizedException('Authentication required');
        }
        return userId;
    }

    private toProfileResponse(user: User): Record<string, unknown> {
        const { password, sessions, preference, ...profile } = user as any;
        return {
            ...profile,
            name: profile.displayName ?? profile.name,
        };
    }

    /**
     * Get the authenticated user's own profile.
     */
    @UseGuards(JwtAuthGuard)
    @Get('me')
    async getMe(@Req() req: Request): Promise<Record<string, unknown>> {
        const user = await this.usersService.findById(this.getAuthUserId(req));
        return this.toProfileResponse(user);
    }

    /**
     * Update the authenticated user's own profile.
     */
    @UseGuards(JwtAuthGuard)
    @Patch('me')
    async updateMe(
        @Req() req: Request,
        @Body() updateProfileDto: UpdateProfileDto,
    ): Promise<Record<string, unknown>> {
        const user = await this.usersService.updateProfile(
            this.getAuthUserId(req),
            updateProfileDto as unknown as Record<string, unknown>,
        );
        return this.toProfileResponse(user);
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

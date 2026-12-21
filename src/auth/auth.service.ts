
import { Injectable, Inject, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { Keypair } from '@stellar/stellar-sdk';
import * as crypto from 'crypto';
import { VerifySignatureDto } from './dto/verify-signature.dto';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import { UsersService } from '../users/users.service';
import { TwoFactorService } from './two-factor/two-factor.service';
import { AuditService } from '../audit-log/audit.service';
import { AuditAction, AuditStatus } from '../audit-log/audit-log.entity';

@Injectable()
export class AuthService {
    constructor(
        private jwtService: JwtService,
        private usersService: UsersService,
        private twoFactorService: TwoFactorService,
        private auditService: AuditService,
        @Inject(CACHE_MANAGER) private cacheManager: Cache,
    ) { }

    async generateChallenge(publicKey: string): Promise<{ message: string }> {
        const nonce = crypto.randomBytes(32).toString('hex');
        const message = `Sign this message to authenticate with StellarSwipe: ${nonce}`;

        // Store challenge in Redis with 5 min TTL
        await this.cacheManager.set(`auth_challenge:${publicKey}`, message, 300000); // 300s = 5m. Check if cache manager expects ms or s.

        return { message };
    }

    async verifySignature(
        dto: VerifySignatureDto,
    ): Promise<{ accessToken: string; refreshToken: string }> {
        const { publicKey, signature, message } = dto;

        // 1. Retrieve challenge from Redis
        const storedMessage = await this.cacheManager.get<string>(`auth_challenge:${publicKey}`);

        if (!storedMessage) {
            throw new UnauthorizedException('Challenge expired or not found. Please request a new challenge.');
        }

        if (storedMessage !== message) {
            throw new UnauthorizedException('Message mismatch. Please sign the correct challenge.');
        }

        // 2. Verify signature
        try {
            const keypair = Keypair.fromPublicKey(publicKey);
            const isValid = keypair.verify(Buffer.from(message), Buffer.from(signature, 'base64'));

            if (!isValid) {
                throw new UnauthorizedException('Invalid signature');
            }
        } catch (error) {
            throw new UnauthorizedException('Signature verification failed');
        }

        // 3. Find or create user
        const user = await this.usersService.findOrCreateByWalletAddress(publicKey);

        // 4. Enforce TOTP when 2FA is enabled (challenge kept so the client can retry)
        if (await this.twoFactorService.isEnabled(user.id)) {
            if (!dto.totpCode && !dto.backupCode) {
                throw new UnauthorizedException({
                    message: 'Two-factor authentication code required',
                    twoFactorRequired: true,
                });
            }
            try {
                await this.twoFactorService.verify(user.id, {
                    token: dto.totpCode,
                    backupCode: dto.backupCode,
                });
            } catch (error) {
                await this.auditService.log({
                    userId: user.id,
                    action: AuditAction.LOGIN_FAILED,
                    resource: 'auth',
                    status: AuditStatus.FAILURE,
                    errorMessage: 'Invalid 2FA code',
                });
                throw error;
            }
        }

        // 5. Clear challenge after successful verification (prevent replay)
        await this.cacheManager.del(`auth_challenge:${publicKey}`);

        // 6. Issue JWT pair using Internal User ID
        return this.completeLogin(user.id, { method: 'wallet' });
    }

    /**
     * Issue an access/refresh token pair and record the login in the audit log.
     */
    async completeLogin(
        userId: string,
        meta: { method: string; ipAddress?: string },
    ): Promise<{ accessToken: string; refreshToken: string }> {
        const payload: JwtPayload = { sub: userId };
        const accessToken = this.jwtService.sign(payload);
        const refreshToken = this.jwtService.sign(
            { ...payload, type: 'refresh' },
            { expiresIn: '7d' },
        );

        await this.auditService.log({
            userId,
            action: AuditAction.LOGIN,
            resource: 'auth',
            ipAddress: meta.ipAddress,
            metadata: { method: meta.method },
        });

        return { accessToken, refreshToken };
    }
}

import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { STORAGE_PROVIDER, StorageProvider } from '../../storage/storage-provider.interface';
import { UsersService } from '../users.service';

export const MAX_AVATAR_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
export const AVATAR_KEY_PREFIX = 'avatars';

/** The fields used from a file parsed by Multer's memory storage. */
export interface AvatarFile {
    buffer: Buffer;
    mimetype: string;
    size: number;
}

const AVATAR_TYPES = [
    { mimeType: 'image/jpeg', extension: 'jpg', signature: Buffer.from([0xff, 0xd8, 0xff]) },
    {
        mimeType: 'image/png',
        extension: 'png',
        signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
];

@Injectable()
export class AvatarService {
    private readonly logger = new Logger(AvatarService.name);

    constructor(
        @Inject(STORAGE_PROVIDER)
        private readonly storage: StorageProvider,
        private readonly usersService: UsersService,
    ) { }

    async upload(userId: string, file?: AvatarFile): Promise<{ avatarUrl: string }> {
        if (!file) {
            throw new BadRequestException('No file provided');
        }
        if (file.size > MAX_AVATAR_SIZE_BYTES) {
            throw new BadRequestException('Avatar must not exceed 5MB');
        }

        // The declared MIME type is client-controlled, so the content has to match it too.
        const type = AVATAR_TYPES.find(
            ({ mimeType, signature }) =>
                mimeType === file.mimetype &&
                file.buffer.subarray(0, signature.length).equals(signature),
        );
        if (!type) {
            throw new BadRequestException('Avatar must be a JPEG or PNG image');
        }

        const key = `${AVATAR_KEY_PREFIX}/${userId}/${randomUUID()}.${type.extension}`;
        await this.storage.upload(key, file.buffer, type.mimeType);
        const avatarUrl = this.storage.getPublicUrl(key);

        try {
            await this.usersService.updateProfile(userId, { avatarUrl });
        } catch (error) {
            await this.storage.delete(key).catch((cleanupError: Error) =>
                this.logger.warn(`Failed to remove orphaned avatar ${key}: ${cleanupError.message}`),
            );
            throw error;
        }

        return { avatarUrl };
    }
}

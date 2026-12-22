import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { FileUploadService } from '../storage/upload/file-upload.service';
import { User } from '../users/entities/user.entity';
import { UserPhoto } from './entities/user-photo.entity';

export const MAX_USER_PHOTOS = 6;

const PHOTO_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export interface PhotoFile {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

export interface PhotoResponse {
  id: string;
  url: string;
  position: number;
  isPrimary: boolean;
}

@Injectable()
export class UserPhotosService {
  constructor(
    @InjectRepository(UserPhoto)
    private readonly photoRepository: Repository<UserPhoto>,
    private readonly fileUploadService: FileUploadService,
    private readonly configService: ConfigService,
  ) {}

  async add(userId: string, file: PhotoFile): Promise<PhotoResponse> {
    // The client's file name is irrelevant, so derive a safe one from the type.
    const stored = await this.fileUploadService.storeFile(
      {
        buffer: file.buffer,
        mimetype: file.mimetype,
        size: file.size,
        originalname: `photo.${PHOTO_EXTENSIONS[file.mimetype] ?? 'bin'}`,
      },
      {
        allowedMimeTypes: Object.keys(PHOTO_EXTENSIONS),
        validateContent: true,
      },
    );

    try {
      return await this.withLockedPhotos(userId, async (manager, photos) => {
        if (photos.length >= MAX_USER_PHOTOS) {
          throw new BadRequestException(
            `A profile can have at most ${MAX_USER_PHOTOS} photos`,
          );
        }
        const photo = await manager.save(
          manager.create(UserPhoto, {
            userId,
            storagePath: stored.storagePath,
            mimeType: file.mimetype,
            position: photos.length,
          }),
        );
        return this.toResponse(photo);
      });
    } catch (error) {
      this.fileUploadService.deleteFile(stored.storagePath);
      throw error;
    }
  }

  async reorder(userId: string, photoIds: string[]): Promise<PhotoResponse[]> {
    return this.withLockedPhotos(userId, async (manager, photos) => {
      const byId = new Map(photos.map((photo) => [photo.id, photo]));
      if (
        photoIds.length !== photos.length ||
        !photoIds.every((id) => byId.has(id))
      ) {
        throw new BadRequestException(
          'photoIds must contain each of your photos exactly once',
        );
      }
      const ordered = await this.savePositions(
        manager,
        photoIds.map((id) => byId.get(id)),
      );
      return ordered.map((photo) => this.toResponse(photo));
    });
  }

  /** Removes a photo and closes the gap, so the next one becomes primary. */
  async remove(userId: string, photoId: string): Promise<void> {
    const storagePath = await this.withLockedPhotos(
      userId,
      async (manager, photos) => {
        const target = photos.find((photo) => photo.id === photoId);
        if (!target) {
          throw new NotFoundException('Photo not found');
        }
        await manager.delete(UserPhoto, { id: photoId });
        await this.savePositions(
          manager,
          photos.filter((photo) => photo.id !== photoId),
        );
        return target.storagePath;
      },
    );
    this.fileUploadService.deleteFile(storagePath);
  }

  async getFile(photoId: string): Promise<{ data: Buffer; mimeType: string }> {
    const photo = await this.photoRepository.findOneBy({ id: photoId });
    if (!photo) {
      throw new NotFoundException('Photo not found');
    }
    return {
      data: this.fileUploadService.readFile(photo.storagePath),
      mimeType: photo.mimeType,
    };
  }

  /** Runs `work` with the user's row locked, serializing gallery changes. */
  private withLockedPhotos<T>(
    userId: string,
    work: (manager: EntityManager, photos: UserPhoto[]) => Promise<T>,
  ): Promise<T> {
    return this.photoRepository.manager.transaction(async (manager) => {
      await manager.findOne(User, {
        where: { id: userId },
        select: ['id'],
        lock: { mode: 'pessimistic_write' },
      });
      const photos = await manager.find(UserPhoto, {
        where: { userId },
        order: { position: 'ASC' },
      });
      return work(manager, photos);
    });
  }

  private savePositions(
    manager: EntityManager,
    photos: UserPhoto[],
  ): Promise<UserPhoto[]> {
    photos.forEach((photo, position) => {
      photo.position = position;
    });
    return manager.save(photos);
  }

  private toResponse(photo: UserPhoto): PhotoResponse {
    const prefix = this.configService.get<string>('app.apiPrefix') ?? 'api';
    const version = this.configService.get<string>('app.apiVersion') ?? 'v1';
    return {
      id: photo.id,
      url: `/${prefix}/${version}/users/photos/${photo.id}`,
      position: photo.position,
      isPrimary: photo.position === 0,
    };
  }
}

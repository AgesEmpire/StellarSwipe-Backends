import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FileUploadModule } from '../storage/upload/file-upload.module';
import { UserPhoto } from './entities/user-photo.entity';
import { UserPhotosController } from './user-photos.controller';
import { UserPhotosService } from './user-photos.service';

@Module({
  imports: [TypeOrmModule.forFeature([UserPhoto]), FileUploadModule],
  controllers: [UserPhotosController],
  providers: [UserPhotosService],
  exports: [UserPhotosService],
})
export class UserPhotosModule {}

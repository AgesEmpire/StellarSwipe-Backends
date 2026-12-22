import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Request,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DEFAULT_MAX_FILE_SIZE } from '../storage/upload/interfaces/file-upload.interface';
import { ReorderPhotosDto } from './dto/reorder-photos.dto';
import {
  PhotoFile,
  PhotoResponse,
  UserPhotosService,
} from './user-photos.service';

@ApiTags('Profile Photos')
@Controller('users')
export class UserPhotosController {
  constructor(private readonly userPhotosService: UserPhotosService) {}

  @Post('me/photos')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: DEFAULT_MAX_FILE_SIZE } }),
  )
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Upload a profile photo (JPEG, PNG or WebP, max 6)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  add(
    // Read from the request rather than @UploadedFile(): the global
    // SanitizationPipe rebuilds parameter objects and would corrupt the buffer.
    @Request() req: { user: { id: string }; file?: PhotoFile },
  ): Promise<PhotoResponse> {
    if (!req.file) {
      throw new BadRequestException('No file provided');
    }
    return this.userPhotosService.add(req.user.id, req.file);
  }

  @Patch('me/photos/order')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reorder profile photos; the first is the avatar' })
  reorder(
    @Request() req: { user: { id: string } },
    @Body() dto: ReorderPhotosDto,
  ): Promise<PhotoResponse[]> {
    return this.userPhotosService.reorder(req.user.id, dto.photoIds);
  }

  @Delete('me/photos/:id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a profile photo' })
  remove(
    @Request() req: { user: { id: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    return this.userPhotosService.remove(req.user.id, id);
  }

  /** Public so the returned URL works directly in image tags. */
  @Get('photos/:id')
  @ApiOperation({ summary: 'Get the image content of a profile photo' })
  async getFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { data, mimeType } = await this.userPhotosService.getFile(id);
    res
      .set({
        'Content-Type': mimeType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=3600',
      })
      .send(data);
  }
}

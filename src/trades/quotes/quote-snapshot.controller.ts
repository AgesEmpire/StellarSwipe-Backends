import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RequireScopes } from '../../api-keys/decorators/require-scopes.decorator';
import { ApiKeyScope } from '../../api-keys/enums/api-key-scope.enum';
import { CreateQuoteSnapshotDto } from './dto/create-quote-snapshot.dto';
import {
  QuoteSnapshotResponse,
  QuoteSnapshotService,
} from './quote-snapshot.service';

/**
 * Trade review quote snapshots. Every operation is scoped to the wallet (or
 * user id) on the authenticated request; snapshots are append-only, so there
 * are no update or delete routes.
 */
@UseGuards(JwtAuthGuard)
@Controller('trades/quotes/snapshots')
export class QuoteSnapshotController {
  constructor(private readonly snapshots: QuoteSnapshotService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(ApiKeyScope.TRADES_WRITE)
  create(
    @Req() req: Request,
    @Body() dto: CreateQuoteSnapshotDto,
  ): Promise<QuoteSnapshotResponse> {
    return this.snapshots.createSnapshot(this.getOwner(req), dto);
  }

  @Get()
  @RequireScopes(ApiKeyScope.TRADES_READ)
  list(
    @Req() req: Request,
    @Query('intentId') intentId?: string,
  ): Promise<QuoteSnapshotResponse[]> {
    return this.snapshots.listSnapshots(this.getOwner(req), intentId);
  }

  @Get(':id')
  @RequireScopes(ApiKeyScope.TRADES_READ)
  get(
    @Req() req: Request,
    @Param('id') id: string,
  ): Promise<QuoteSnapshotResponse> {
    return this.snapshots.getSnapshot(this.getOwner(req), id);
  }

  private getOwner(req: Request): string {
    const user = (req as any)?.user;
    const owner = user?.walletAddress ?? user?.id ?? user?.userId;
    if (!owner || typeof owner !== 'string') {
      throw new UnauthorizedException('Authentication required');
    }
    return owner;
  }
}

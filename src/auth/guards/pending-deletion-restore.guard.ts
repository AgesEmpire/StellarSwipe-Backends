import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Authenticates a user whose account is inside its deletion grace period, but
 * only so they can cancel the deletion. JwtStrategy reads the flag set here and
 * rejects pending-deletion accounts for every other guard.
 */
@Injectable()
export class PendingDeletionRestoreGuard extends AuthGuard('jwt') {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().allowPendingDeletion = true;
    return super.canActivate(context) as any;
  }
}

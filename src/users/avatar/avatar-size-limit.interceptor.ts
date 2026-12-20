import {
    BadRequestException,
    CallHandler,
    ExecutionContext,
    Injectable,
    NestInterceptor,
    PayloadTooLargeException,
} from '@nestjs/common';
import { Observable, catchError, throwError } from 'rxjs';

/**
 * FileInterceptor aborts oversized uploads with a 413; the avatar endpoint
 * reports every invalid file as a 400. Must be listed before FileInterceptor.
 */
@Injectable()
export class AvatarSizeLimitInterceptor implements NestInterceptor {
    intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
        return next.handle().pipe(
            catchError((error) =>
                throwError(() =>
                    error instanceof PayloadTooLargeException
                        ? new BadRequestException('Avatar must not exceed 5MB')
                        : error,
                ),
            ),
        );
    }
}

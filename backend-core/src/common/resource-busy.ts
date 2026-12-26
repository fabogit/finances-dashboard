import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { catchError, Observable, throwError } from 'rxjs';
import type { ApiErrorCode } from './api-error-codes.js';
import { BUSY_RETRY_AFTER_SECONDS } from './row-lock.js';

/**
 * 503: the resource is busy with another write, retry (D-140). A module
 * throws it, with its own code (`ACCOUNT_BUSY`, `CATEGORY_BUSY`), when a
 * write could not get its row locks in time, or was aborted to break a
 * deadlock (src/common/row-lock.ts); RetryAfterInterceptor adds the
 * `Retry-After` header.
 */
export class ResourceBusyException extends ServiceUnavailableException {
  constructor(
    message: string,
    code: ApiErrorCode,
    readonly retryAfterSeconds: number = BUSY_RETRY_AFTER_SECONDS,
  ) {
    super(message, code);
  }
}

/**
 * Sets `Retry-After` on the response to a ResourceBusyException, before the
 * global exception filter writes its body; every other error passes
 * untouched. Global (app-setup.ts), so that every module's busy answer
 * carries it.
 */
@Injectable()
export class RetryAfterInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (
          error instanceof ResourceBusyException &&
          context.getType() === 'http'
        ) {
          context
            .switchToHttp()
            .getResponse<ServerResponse>()
            .setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        return throwError(() => error);
      }),
    );
  }
}

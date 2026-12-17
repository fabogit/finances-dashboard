import {
  CallHandler,
  ConflictException,
  ExecutionContext,
} from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';
import {
  ResourceBusyException,
  RetryAfterInterceptor,
} from './resource-busy.js';
import { BUSY_RETRY_AFTER_SECONDS } from './row-lock.js';

describe('RetryAfterInterceptor', () => {
  const run = async (error: Error) => {
    const setHeader = vi.fn();
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({ getResponse: () => ({ setHeader }) }),
    } as unknown as ExecutionContext;
    const next: CallHandler = { handle: () => throwError(() => error) };
    await expect(
      lastValueFrom(new RetryAfterInterceptor().intercept(context, next)),
    ).rejects.toBe(error);
    return setHeader;
  };

  it('sets Retry-After on a busy resource and lets the error through', async () => {
    const setHeader = await run(
      new ResourceBusyException('busy', 'ACCOUNT_BUSY'),
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Retry-After',
      String(BUSY_RETRY_AFTER_SECONDS),
    );
  });

  it('leaves any other error alone', async () => {
    const setHeader = await run(new ConflictException('taken'));
    expect(setHeader).not.toHaveBeenCalled();
  });
});

describe('ResourceBusyException', () => {
  it('answers 503 with its code in error', () => {
    const exception = new ResourceBusyException('busy', 'ACCOUNT_BUSY');
    expect(exception.getStatus()).toBe(503);
    expect(exception.getResponse()).toEqual({
      statusCode: 503,
      message: 'busy',
      error: 'ACCOUNT_BUSY',
    });
    expect(exception.retryAfterSeconds).toBe(BUSY_RETRY_AFTER_SECONDS);
  });
});

import { HttpStatus } from '@nestjs/common';
import { API_ERROR_CODE_AREAS } from './api-error-codes.js';
import {
  badGateway,
  badRequest,
  conflict,
  forbidden,
  gatewayTimeout,
  lengthRequired,
  notFound,
  payloadTooLarge,
  serviceUnavailable,
  unprocessable,
} from './api-exceptions.js';
import { apiErrorsOf } from './decorators/api-errors.decorator.js';

describe('the exceptions of the API (D-140)', () => {
  it.each([
    [notFound, 404],
    [conflict, 409],
    [payloadTooLarge, 413],
    [unprocessable, 422],
    [forbidden, 403],
    [lengthRequired, 411],
  ])('%o answers %i with the code in error', (build, status) => {
    const exception = build('what happened', 'ACCOUNT_NOT_FOUND');

    expect(exception.getStatus()).toBe(status);
    expect(exception.getResponse()).toEqual({
      statusCode: status,
      message: 'what happened',
      error: 'ACCOUNT_NOT_FOUND',
    });
  });

  it.each([
    [badGateway, 502],
    [serviceUnavailable, 503],
    [gatewayTimeout, 504],
  ])('%o answers %i with the code and keeps the cause', (build, status) => {
    const cause = new Error('refused');

    const exception = build('what happened', 'SCIENCE_TIMEOUT', cause);

    expect(exception.getStatus()).toBe(status);
    expect(exception.getResponse()).toEqual({
      statusCode: status,
      message: 'what happened',
      error: 'SCIENCE_TIMEOUT',
    });
    expect(exception.cause).toBe(cause);
  });

  it('a bad request has no code of its own, and keeps the cause', () => {
    const cause = new Error('refused');

    const exception = badRequest('what is wrong', { cause });

    expect(exception.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(exception.getResponse()).toEqual({
      statusCode: HttpStatus.BAD_REQUEST,
      message: 'what is wrong',
      error: 'Bad Request',
    });
    expect(exception.cause).toBe(cause);
  });

  it('a code that is not defined does not compile', () => {
    const documented = apiErrorsOf({
      ACCOUNT_BUSY: { status: HttpStatus.SERVICE_UNAVAILABLE, description: '' },
    });
    // Never called: tsc reads it, and fails on a marked line that compiles.
    const refused = () => {
      // @ts-expect-error a code that is not defined cannot be thrown
      notFound('what happened', 'ACOUNT_NOT_FOUND');
      // @ts-expect-error a code that is not defined cannot be thrown
      badGateway('what happened', 'SCIENCE_TIMEOUT_ERROR', undefined);
      // @ts-expect-error a code that is not in the table cannot be documented
      documented('ACCOUNT_BUZY');
      apiErrorsOf({
        // @ts-expect-error a code that is not defined cannot enter a table
        ACOUNT_BUSY: { status: HttpStatus.CONFLICT, description: '' },
      });
    };

    expect(refused).toBeInstanceOf(Function);
  });

  it('defines no code twice', () => {
    const codes = API_ERROR_CODE_AREAS.flatMap((area) => Object.values(area));

    expect(codes).toHaveLength(new Set(codes).size);
  });
});

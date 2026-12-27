import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ApiErrorCode } from './api-error-codes.js';

/*
 * The only places that build the exceptions of Nest that carry a code: a code
 * that is not defined does not compile here, and the lint refuses the classes
 * anywhere else (.oxlintrc.json).
 */

/** 404 with `code` in `error`. */
export function notFound(
  message: string,
  code: ApiErrorCode,
): NotFoundException {
  return new NotFoundException(message, code);
}

/** 409 with `code` in `error`. */
export function conflict(
  message: string,
  code: ApiErrorCode,
): ConflictException {
  return new ConflictException(message, code);
}

/** 422 with `code` in `error`. */
export function unprocessable(
  message: string,
  code: ApiErrorCode,
): UnprocessableEntityException {
  return new UnprocessableEntityException(message, code);
}

/** 403 with `code` in `error`. */
export function forbidden(
  message: string,
  code: ApiErrorCode,
): ForbiddenException {
  return new ForbiddenException(message, code);
}

/** 413 with `code` in `error`. */
export function payloadTooLarge(
  message: string,
  code: ApiErrorCode,
): PayloadTooLargeException {
  return new PayloadTooLargeException(message, code);
}

/** 411 with `code` in `error`: Nest has no class for it. */
export function lengthRequired(
  message: string,
  code: ApiErrorCode,
): HttpException {
  return new HttpException(
    HttpException.createBody(message, code, HttpStatus.LENGTH_REQUIRED),
    HttpStatus.LENGTH_REQUIRED,
  );
}

/** 400 for a request that is not valid: it has no code of its own. */
export function badRequest(
  message: string,
  options?: { cause?: unknown },
): BadRequestException {
  return new BadRequestException(message, options);
}

/** 502 with `code` in `error`; `cause` is what the log reads. */
export function badGateway(
  message: string,
  code: ApiErrorCode,
  cause: unknown,
): BadGatewayException {
  return new BadGatewayException(message, { cause, description: code });
}

/** 503 with `code` in `error`; `cause` is what the log reads. */
export function serviceUnavailable(
  message: string,
  code: ApiErrorCode,
  cause: unknown,
): ServiceUnavailableException {
  return new ServiceUnavailableException(message, { cause, description: code });
}

/** 504 with `code` in `error`; `cause` is what the log reads. */
export function gatewayTimeout(
  message: string,
  code: ApiErrorCode,
  cause: unknown,
): GatewayTimeoutException {
  return new GatewayTimeoutException(message, { cause, description: code });
}

import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { STATUS_CODES } from 'node:http';
import { FilterErrorCode } from '../api-error-codes.js';
import type { ApiError } from '../api-error.schema.js';
import {
  PrismaErrorCode,
  sqlStateOf,
  uniqueFieldsOf,
} from '../prisma-errors.js';
import {
  describeException,
  isDatabaseError,
  stackCallsOf,
} from './error-log.js';

/**
 * SQLSTATE of a foreign key violation in PostgreSQL (foreign_key_violation): a
 * write whose reference has no target, or, before PostgreSQL 18, a delete that
 * a RESTRICT key refuses.
 */
const FOREIGN_KEY_VIOLATION = '23503';

/**
 * SQLSTATE of a RESTRICT violation in PostgreSQL 18 and later
 * (restrict_violation): deleting, or changing the key of, a row that a RESTRICT
 * foreign key still references. It was 23503 before 18; the database runs 19.
 * https://www.postgresql.org/docs/18/release-18.html
 */
const RESTRICT_VIOLATION = '23001';

/** SQLSTATE of a unique violation in PostgreSQL. */
const UNIQUE_VIOLATION = '23505';

interface ErrorResponseObject {
  statusCode: number;
  message: string | string[];
  error: string;
}

/**
 * Answers every error with the body `ApiError`: an HTTP exception with its own
 * status and code, the database errors a request can cause with a `DB_…` code
 * (D-137), and anything else with a generic `500`.
 *
 * The log has the status, the code and the route of every error, its
 * type and the names of the schema when it comes from the database, and for a
 * `5xx` its type and the calls of its stack. Never a message: one can hold a
 * name, a balance or a text of the bank (D-171).
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();

    // What is not recognised below keeps these: the original message can name
    // tables, constraints, SQL or the internals of a module.
    let httpStatus: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errorCode: string = FilterErrorCode.INTERNAL_ERROR;
    // --- 1. Standard HTTP Error Handling ---
    if (exception instanceof HttpException) {
      httpStatus = exception.getStatus();
      const response = exception.getResponse();

      if (typeof response === 'string') {
        // An exception built from a bare message, as the Node adapter does
        // for body parser errors (413, 415): the code is the status's reason
        // phrase, as for Nest's built-in exceptions
        message = response;
        errorCode = STATUS_CODES[httpStatus] ?? errorCode;
      } else if (typeof response === 'object' && response !== null) {
        const responseObj = response as ErrorResponseObject;

        if (Array.isArray(responseObj.message)) {
          message = responseObj.message.join(', ');
        } else if (typeof responseObj.message === 'string') {
          message = responseObj.message;
        }

        if (typeof responseObj.error === 'string') {
          errorCode = responseObj.error;
        }
      }
    }

    // --- 2. Prisma Error Handling ---
    else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const code = exception.code;

      // P2002: Unique constraint failed
      if (code === PrismaErrorCode.UNIQUE_CONSTRAINT) {
        httpStatus = HttpStatus.CONFLICT;

        const fields = uniqueFieldsOf(exception);
        message = fields
          ? `Duplicate entry for field: ${fields}`
          : 'Duplicate entry';
        errorCode = FilterErrorCode.DB_CONFLICT;
      }

      // P2010 from raw SQL with SQLSTATE 23505: the same unique violation,
      // answered the same, but with no fields, since a raw query names no
      // model and the index name is not for the client
      else if (
        code === PrismaErrorCode.RAW_QUERY &&
        sqlStateOf(exception) === UNIQUE_VIOLATION
      ) {
        httpStatus = HttpStatus.CONFLICT;
        message = 'Duplicate entry';
        errorCode = FilterErrorCode.DB_CONFLICT;
      }

      // P2003, or P2010 from raw SQL: a foreign key rejected the write. A
      // reference to another user's row fails exactly like a reference to a
      // row that does not exist (D-111), and deleting a row still referenced
      // fails the same way; the message names neither the constraint nor the
      // field, so it reveals nothing about other users' rows. The modules
      // check references before writing: this is the safety net (D-48).
      // The Prisma Client reports a refused delete as P2003 whatever its
      // SQLSTATE; raw SQL gives 23001 for a RESTRICT key (D-137).
      else if (
        code === PrismaErrorCode.FOREIGN_KEY ||
        (code === PrismaErrorCode.RAW_QUERY &&
          [FOREIGN_KEY_VIOLATION, RESTRICT_VIOLATION].includes(
            sqlStateOf(exception) ?? '',
          ))
      ) {
        httpStatus = HttpStatus.CONFLICT;
        message =
          'The request references a record that does not exist, or the record is still referenced';
        errorCode = FilterErrorCode.DB_FOREIGN_KEY;
      }

      // P2025: Record not found
      else if (code === PrismaErrorCode.RECORD_NOT_FOUND) {
        httpStatus = HttpStatus.NOT_FOUND;
        message = 'Record not found';
        errorCode = FilterErrorCode.DB_NOT_FOUND;
      }
    }

    const request: unknown = ctx.getRequest();
    const requestUrl = httpAdapter.getRequestUrl(request) as string;
    const method = httpAdapter.getRequestMethod(request) as string;

    // Logging: the query string is a text of the user too
    const [path] = requestUrl.split('?', 1);
    const line = `${httpStatus} ${errorCode} ${method} ${path}`;
    if (httpStatus >= 500) {
      const calls = stackCallsOf(exception);
      this.logger.error(
        `${line} ${describeException(exception)}`,
        ...(calls === undefined ? [] : [calls]),
      );
    } else if (isDatabaseError(exception)) {
      // The answer says little of where it failed (D-137): the log does
      this.logger.warn(`${line} ${describeException(exception)}`);
    } else {
      this.logger.warn(line);
    }

    const responseBody: ApiError = {
      statusCode: httpStatus,
      timestamp: new Date().toISOString(),
      path: requestUrl,
      message: message,
      error: errorCode,
    };

    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
  }
}

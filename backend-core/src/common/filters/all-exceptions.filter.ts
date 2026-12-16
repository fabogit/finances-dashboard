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

/**
 * The PostgreSQL error code (SQLSTATE) behind a Prisma error, as the driver
 * adapter of Prisma 7 reports it; undefined when the error did not come from
 * the database.
 */
function sqlStateOf(
  exception: Prisma.PrismaClientKnownRequestError,
): string | undefined {
  const adapterError = exception.meta?.driverAdapterError as
    | { cause?: { originalCode?: unknown } }
    | undefined;
  const code = adapterError?.cause?.originalCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * The fields of the unique constraint behind a P2002. Prisma 7 with the
 * PostgreSQL driver adapter puts no `target` in the meta, only the name of
 * the index; Prisma names it `{Model}_{field}_{field}_key`, or `{Model}_pkey`
 * for the primary key, and field names have no underscore. An index named
 * otherwise is given as it is.
 */
function uniqueFieldsOf(
  exception: Prisma.PrismaClientKnownRequestError,
): string | undefined {
  const target = exception.meta?.target;
  if (Array.isArray(target)) return target.join(', ');
  if (typeof target === 'string') return target;

  const adapterError = exception.meta?.driverAdapterError as
    | { cause?: { constraint?: { index?: unknown; fields?: unknown } } }
    | undefined;
  const constraint = adapterError?.cause?.constraint;
  if (Array.isArray(constraint?.fields)) return constraint.fields.join(', ');
  const index = constraint?.index;
  if (typeof index !== 'string') return undefined;

  const model = exception.meta?.modelName;
  if (typeof model === 'string') {
    if (index === `${model}_pkey`) return 'id';
    const prefix = `${model}_`;
    if (index.startsWith(prefix) && index.endsWith('_key')) {
      return index
        .slice(prefix.length, -'_key'.length)
        .split('_')
        .map((name) => fieldNamed(model, name))
        .join(', ');
    }
  }
  return index;
}

/**
 * The field of `model` that a piece of an index name stands for. PostgreSQL
 * allows 63 characters in a name and Prisma cuts a longer one inside its last
 * field, so `ImportTemplateCategoryMapping_userId_templateId_bankCategor_key`
 * ends with `bankCategor` for `bankCategory`: the field is the only one of the
 * model that starts with the piece. A piece that is a whole field name, or that
 * more than one field starts with, stays as it is.
 */
function fieldNamed(model: string, name: string): string {
  const fields = Prisma.dmmf.datamodel.models
    .find((m) => m.name === model)
    ?.fields.map((f) => f.name);
  if (!fields || fields.includes(name)) return name;
  const candidates = fields.filter((f) => f.startsWith(name));
  return candidates.length === 1 ? candidates[0] : name;
}

interface ErrorResponseObject {
  statusCode: number;
  message: string | string[];
  error: string;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();

    let httpStatus: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let errorCode = 'INTERNAL_ERROR';
    // What the log says about an unexpected error. The body of a 500 keeps
    // the generic message: the original can name tables, constraints, SQL or
    // the internals of a module.
    let detail: string | undefined;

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
      if (code === 'P2002') {
        httpStatus = HttpStatus.CONFLICT;

        const fields = uniqueFieldsOf(exception);
        message = fields
          ? `Duplicate entry for field: ${fields}`
          : 'Duplicate entry';
        errorCode = 'DB_CONFLICT';
      }

      // P2010 from raw SQL with SQLSTATE 23505: the same unique violation,
      // answered the same, but with no fields, since a raw query names no
      // model and the index name is not for the client
      else if (code === 'P2010' && sqlStateOf(exception) === UNIQUE_VIOLATION) {
        httpStatus = HttpStatus.CONFLICT;
        message = 'Duplicate entry';
        errorCode = 'DB_CONFLICT';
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
        code === 'P2003' ||
        (code === 'P2010' &&
          [FOREIGN_KEY_VIOLATION, RESTRICT_VIOLATION].includes(
            sqlStateOf(exception) ?? '',
          ))
      ) {
        httpStatus = HttpStatus.CONFLICT;
        message =
          'The request references a record that does not exist, or the record is still referenced';
        errorCode = 'DB_FOREIGN_KEY';
      }

      // P2025: Record not found
      else if (code === 'P2025') {
        httpStatus = HttpStatus.NOT_FOUND;
        message = 'Record not found';
        errorCode = 'DB_NOT_FOUND';
      } else {
        detail = `Database Error: ${exception.message}`;
        errorCode = `DB_${code}`;
      }
    }

    // --- 3. Generic Error Handling ---
    else if (exception instanceof Error) {
      detail = `${exception.name}: ${exception.message}`;
    }

    // Logging
    if (httpStatus >= 500) {
      this.logger.error(
        `Exception: ${detail ?? message}`,
        (exception as Error).stack,
      );
    } else {
      this.logger.warn(`Exception: ${message}`);
    }

    const requestUrl = httpAdapter.getRequestUrl(ctx.getRequest()) as string;

    const responseBody = {
      statusCode: httpStatus,
      timestamp: new Date().toISOString(),
      path: requestUrl,
      message: message,
      error: errorCode,
    };

    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
  }
}

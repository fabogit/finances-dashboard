import type { ArgumentsHost } from '@nestjs/common';
import {
  BadRequestException,
  HttpException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { apiErrorSchema } from '../api-error.schema.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

/** A Prisma error as the PostgreSQL driver adapter of Prisma 7 reports it. */
const prismaError = (
  code: string,
  message: string,
  cause: Record<string, unknown>,
) =>
  new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta: {
      modelName: 'Transaction',
      driverAdapterError: { name: 'DriverAdapterError', cause },
    },
  });

const foreignKeyCause = {
  originalCode: '23503',
  originalMessage:
    'insert or update on table "Transaction" violates foreign key constraint "Transaction_userId_payeeId_fkey"',
  kind: 'ForeignKeyConstraintViolation',
  constraint: { index: 'Transaction_userId_payeeId_fkey' },
};

/** A delete refused by a RESTRICT key: SQLSTATE 23001 from PostgreSQL 18 on. */
const restrictCause = {
  originalCode: '23001',
  originalMessage:
    'update or delete on table "Payee" violates RESTRICT setting of foreign key constraint "Transaction_userId_payeeId_fkey" on table "Transaction"',
  kind: 'RestrictViolation',
  constraint: { index: 'Transaction_userId_payeeId_fkey' },
};

describe('AllExceptionsFilter', () => {
  const PATH = '/api/v1/transactions';
  const request = {};
  const response = {};

  let reply: ReturnType<typeof vi.fn>;
  let filter: AllExceptionsFilter;
  let host: ArgumentsHost;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    reply = vi.fn();
    const adapterHost = {
      httpAdapter: { getRequestUrl: () => PATH, reply },
    } as unknown as HttpAdapterHost;
    filter = new AllExceptionsFilter(adapterHost);
    host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The body and status passed to the adapter's reply. */
  const replied = () => {
    expect(reply).toHaveBeenCalledTimes(1);
    const [res, body, status] = reply.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
      number,
    ];
    expect(res).toBe(response);
    return { body, status };
  };

  // The schema Swagger shows for every error: a field added, dropped or
  // renamed on one side only fails here.
  it.each([
    [
      400,
      'a failed validation',
      new BadRequestException(['name: Too small', 'type: Invalid option']),
    ],
    [
      404,
      'an exception with a code',
      new NotFoundException('Account not found', 'ACCOUNT_NOT_FOUND'),
    ],
    [
      409,
      'a database error',
      prismaError('P2003', 'Foreign key constraint violated', foreignKeyCause),
    ],
    [413, 'a bare message', new HttpException('request entity too large', 413)],
    [500, 'an unexpected error', new Error('unexpected')],
  ])(
    'should answer the body Swagger documents: %i, %s',
    (status, _, exception) => {
      filter.catch(exception, host);

      const { body } = replied();
      expect(apiErrorSchema.strict().parse(body)).toEqual(body);
      expect(body.statusCode).toBe(status);
    },
  );

  describe('an HttpException built from a bare message', () => {
    it('should use the reason phrase of the status as the error code', () => {
      // As the Node adapter builds it for a JSON body over the limit
      filter.catch(new HttpException('request entity too large', 413), host);

      const { body, status } = replied();
      expect(status).toBe(413);
      expect(body).toEqual({
        statusCode: 413,
        timestamp: expect.any(String) as string,
        path: PATH,
        message: 'request entity too large',
        error: 'Payload Too Large',
      });
    });

    it('should fall back to INTERNAL_ERROR for a status with no reason phrase', () => {
      filter.catch(new HttpException('unknown status', 599), host);

      const { body, status } = replied();
      expect(status).toBe(599);
      expect(body).toMatchObject({
        statusCode: 599,
        message: 'unknown status',
        error: 'INTERNAL_ERROR',
      });
    });
  });

  it('should keep the error code of a built-in exception', () => {
    filter.catch(new PayloadTooLargeException('File too large'), host);

    const { body } = replied();
    expect(body).toMatchObject({
      statusCode: 413,
      message: 'File too large',
      error: 'Payload Too Large',
    });
  });

  it('should join the messages of a validation failure into one string', () => {
    // As ValidationPipe builds it: one message per failed field
    filter.catch(
      new BadRequestException([
        'amount must be a decimal number',
        'date must be a valid ISO 8601 date string',
      ]),
      host,
    );

    const { body, status } = replied();
    expect(status).toBe(400);
    expect(body).toMatchObject({
      statusCode: 400,
      message:
        'amount must be a decimal number, date must be a valid ISO 8601 date string',
      error: 'Bad Request',
    });
  });

  // A reference to another user's row and to a row that does not exist fail
  // the same way, so the answer reveals nothing about other users' rows. The
  // modules check references before writing; this is the safety net (D-48).
  describe('a foreign key violation', () => {
    it.each([
      [
        'P2003, from the Prisma Client',
        prismaError(
          'P2003',
          'Foreign key constraint violated on the constraint: `Transaction_userId_payeeId_fkey`',
          foreignKeyCause,
        ),
      ],
      [
        'P2010 with 23503, from raw SQL',
        prismaError(
          'P2010',
          'Raw query failed. Code: `23503`. Message: `insert or update on table "Transaction" violates foreign key constraint "Transaction_userId_payeeId_fkey"`',
          foreignKeyCause,
        ),
      ],
      [
        'P2003 with 23001, a delete refused by a RESTRICT key',
        prismaError(
          'P2003',
          'Foreign key constraint violated on the constraint: `Transaction_userId_payeeId_fkey`',
          restrictCause,
        ),
      ],
      [
        'P2010 with 23001, a delete refused by a RESTRICT key from raw SQL',
        prismaError(
          'P2010',
          'Raw query failed. Code: `23001`. Message: `update or delete on table "Payee" violates RESTRICT setting of foreign key constraint "Transaction_userId_payeeId_fkey" on table "Transaction"`',
          restrictCause,
        ),
      ],
    ])('should answer %s with a 409 and a generic message', (_, exception) => {
      filter.catch(exception, host);

      const { body, status } = replied();
      expect(status).toBe(409);
      expect(body).toMatchObject({ statusCode: 409, error: 'DB_FOREIGN_KEY' });
      expect(body.message).not.toMatch(/fkey|constraint|payee|transaction/i);
    });

    // A raw INSERT that collides is a unique violation like any other: it
    // answers 409 DB_CONFLICT, not a 500, and names no constraint or field.
    it('should answer P2010 with 23505, from raw SQL, a 409 without naming the constraint', () => {
      filter.catch(
        prismaError(
          'P2010',
          'Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "Payee_pkey"`',
          { originalCode: '23505' },
        ),
        host,
      );

      const { body, status } = replied();
      expect(status).toBe(409);
      expect(body).toMatchObject({
        statusCode: 409,
        error: 'DB_CONFLICT',
        message: 'Duplicate entry',
      });
    });

    it('should leave another raw SQL error a 500', () => {
      filter.catch(
        prismaError('P2010', 'Raw query failed. Code: `42P01`.', {
          originalCode: '42P01',
        }),
        host,
      );

      expect(replied().status).toBe(500);
    });
  });

  // Prisma 7 with the PostgreSQL adapter puts no `target` in the meta of a
  // P2002: the fields come from the name of the unique index instead.
  describe('a unique constraint violation', () => {
    const uniqueError = (meta: Record<string, unknown>) =>
      new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the constraint: `Payee_userId_nameKey_key`',
        { code: 'P2002', clientVersion: Prisma.prismaVersion.client, meta },
      );
    const adapterMeta = (index: string, modelName = 'Payee') => ({
      modelName,
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: {
          originalCode: '23505',
          kind: 'UniqueConstraintViolation',
          constraint: { index },
        },
      },
    });

    it.each([
      [
        'an index of the adapter',
        adapterMeta('Payee_userId_nameKey_key'),
        'userId, nameKey',
      ],
      ['the primary key', adapterMeta('Payee_pkey'), 'id'],
      [
        'an index with another name',
        adapterMeta('payee_custom_unique'),
        'payee_custom_unique',
      ],
      ['a target', { target: ['userId', 'nameKey'] }, 'userId, nameKey'],
      [
        'an index whose name Prisma cut to 63 characters (#158)',
        adapterMeta(
          'ImportTemplateCategoryMapping_userId_templateId_bankCategor_key',
          'ImportTemplateCategoryMapping',
        ),
        'userId, templateId, bankCategory',
      ],
      [
        'an index of three fields with a whole name',
        adapterMeta(
          'RuleConditionReference_userId_conditionId_accountId_key',
          'RuleConditionReference',
        ),
        'userId, conditionId, accountId',
      ],
    ])('should name the fields from %s', (_, meta, fields) => {
      filter.catch(uniqueError(meta), host);

      const { body, status } = replied();
      expect(status).toBe(409);
      expect(body).toMatchObject({
        message: `Duplicate entry for field: ${fields}`,
        error: 'DB_CONFLICT',
      });
    });

    it('should not write undefined when nothing names the fields', () => {
      filter.catch(uniqueError({}), host);

      expect(replied().body).toMatchObject({ message: 'Duplicate entry' });
    });
  });

  it('should answer 404 DB_NOT_FOUND to a record that is not there (P2025)', () => {
    filter.catch(prismaError('P2025', 'No record was found', {}), host);

    expect(replied()).toMatchObject({
      status: 404,
      body: { error: 'DB_NOT_FOUND', message: 'Record not found' },
    });
  });

  // A 500 is a bug: its message can name tables, constraints, SQL or the
  // internals of a module, so it goes to the log and the body stays generic.
  describe('an unexpected error', () => {
    const SECRET = 'relation "Transaction" violates check "Transaction_amount"';

    it.each([
      [
        'a Prisma error with another code',
        prismaError('P2010', `Raw query failed: ${SECRET}`, {
          originalCode: '23514',
        }),
        `P2010: Raw query failed: ${SECRET}`,
      ],
      ['an Error', new Error(SECRET), SECRET],
      [
        'an error of the user scope',
        Object.assign(new Error(SECRET), { name: 'MissingUserContextError' }),
        `MissingUserContextError: ${SECRET}`,
      ],
    ])(
      'should answer %s with a generic message and log the original',
      (_, exception, logged) => {
        const logError = vi
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        filter.catch(exception, host);

        const { body, status } = replied();
        expect(status).toBe(500);
        expect(body).toMatchObject({
          message: 'Internal server error',
          error: 'INTERNAL_ERROR',
        });
        expect(JSON.stringify(body)).not.toContain('Transaction');
        expect(logError).toHaveBeenCalledWith(
          expect.stringContaining(logged),
          expect.any(String),
        );
      },
    );
  });
});

import type { ArgumentsHost } from '@nestjs/common';
import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import type { MockInstance } from 'vitest';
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

  let url: string;
  let warn: MockInstance<Logger['warn']>;
  let error: MockInstance<Logger['error']>;
  let reply: ReturnType<typeof vi.fn>;
  let filter: AllExceptionsFilter;
  let host: ArgumentsHost;

  beforeEach(() => {
    url = PATH;
    warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    reply = vi.fn();
    const adapterHost = {
      httpAdapter: {
        getRequestUrl: () => url,
        getRequestMethod: () => 'POST',
        reply,
      },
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
  // internals of a module, so the body stays generic.
  it.each([
    [
      'a Prisma error with another code',
      prismaError('P2010', 'Raw query failed: relation "Transaction"', {
        originalCode: '23514',
      }),
    ],
    ['an Error', new Error('relation "Transaction"')],
    ['a value that is not an Error', 'relation "Transaction"'],
    ['null', null],
  ])('should answer %s with a generic 500', (_, exception) => {
    filter.catch(exception, host);

    const { body, status } = replied();
    expect(status).toBe(500);
    expect(body).toMatchObject({
      message: 'Internal server error',
      error: 'INTERNAL_ERROR',
    });
    expect(JSON.stringify(body)).not.toContain('Transaction');
  });

  // A message can hold a text of the bank, a name or a balance, and the log
  // is kept by `docker logs`: no message reaches it (D-171).
  describe('the log', () => {
    const SECRET = 'Zanzibar holidays';
    /** A text of the bank that imitates a line of a stack. */
    const FAKE_FRAME = `${SECRET}\n    at ${SECRET} (file.ts:1:1)`;

    /** What the filter wrote, whatever the level. */
    const logged = () =>
      JSON.stringify([...warn.mock.calls, ...error.mock.calls]);

    it('should have the status, the code and the route of a refused request', () => {
      url = `${PATH}?text=${SECRET}`;
      filter.catch(new NotFoundException(SECRET, 'ACCOUNT_NOT_FOUND'), host);

      expect(warn.mock.calls).toEqual([[`404 ACCOUNT_NOT_FOUND POST ${PATH}`]]);
      expect(error).not.toHaveBeenCalled();
    });

    // The answer names no constraint, so the log is where to read it
    it.each([
      [
        'P2002',
        {
          originalCode: '23505',
          kind: 'UniqueConstraintViolation',
          constraint: { index: 'Payee_userId_nameKey_key' },
          table: 'Payee',
        },
        '409 DB_CONFLICT',
        'P2002 23505 UniqueConstraintViolation table=Payee constraint=Payee_userId_nameKey_key',
      ],
      [
        'P2002 known by its fields',
        {
          originalCode: '23505',
          kind: 'UniqueConstraintViolation',
          constraint: { fields: ['userId', 'nameKey'] },
        },
        '409 DB_CONFLICT',
        'P2002 23505 UniqueConstraintViolation table=Transaction constraint=userId,nameKey',
      ],
      [
        'P2003',
        foreignKeyCause,
        '409 DB_FOREIGN_KEY',
        'P2003 23503 ForeignKeyConstraintViolation table=Transaction constraint=Transaction_userId_payeeId_fkey',
      ],
      ['P2025', {}, '404 DB_NOT_FOUND', 'P2025 table=Transaction'],
    ])(
      'should have the names of the database for a refused %s',
      (code, cause, expected, details) => {
        filter.catch(
          prismaError(code.slice(0, 5), SECRET, {
            ...cause,
            originalMessage: SECRET,
          }),
          host,
        );

        expect(warn.mock.calls).toEqual([
          [`${expected} POST ${PATH} PrismaClientKnownRequestError ${details}`],
        ]);
      },
    );

    it.each([
      ['an Error', new Error(SECRET), 'Error'],
      [
        'an Error with a cause',
        new Error(SECRET, { cause: new Error(SECRET) }),
        'Error',
      ],
      ['an Error with no message', new Error(), 'Error'],
      [
        'a message that imitates a stack',
        new TypeError(FAKE_FRAME),
        'TypeError',
      ],
      [
        'a Prisma error, with the code of Prisma and of PostgreSQL',
        prismaError('P2010', SECRET, {
          originalCode: '23514',
          originalMessage: SECRET,
          // The word of the adapter for what it has no word for
          kind: 'postgres',
          detail: SECRET,
          hint: SECRET,
        }),
        'PrismaClientKnownRequestError P2010 23514 table=Transaction',
      ],
      [
        'a column that does not exist, with its name',
        prismaError('P2022', SECRET, {
          originalCode: '42703',
          originalMessage: SECRET,
          kind: 'ColumnNotFound',
          column: 'Transaction.notes',
        }),
        'PrismaClientKnownRequestError P2022 42703 ColumnNotFound table=Transaction column=Transaction.notes',
      ],
      [
        // The adapter cuts the message of PostgreSQL, which for a write is
        // `column "notes" of relation "Transaction" does not exist`
        'a column that a write does not find, with its name',
        prismaError('P2022', SECRET, {
          originalCode: '42703',
          kind: 'ColumnNotFound',
          column: 'notes of relation Transaction',
        }),
        'PrismaClientKnownRequestError P2022 42703 ColumnNotFound table=Transaction column=notes',
      ],
      [
        'a table that does not exist, before the one of the operation',
        prismaError('P2021', SECRET, {
          originalCode: '42P01',
          kind: 'TableDoesNotExist',
          table: 'public.Payee',
        }),
        'PrismaClientKnownRequestError P2021 42P01 TableDoesNotExist table=public.Payee',
      ],
      [
        // The adapter looks for `Key (…)` in the detail of PostgreSQL, which
        // for this error is the whole row: here a note with "Key (Marco)"
        'a required field left empty, without the fields, which are values',
        prismaError('P2011', SECRET, {
          originalCode: '23502',
          kind: 'NullConstraintViolation',
          constraint: { fields: ['Marco'] },
        }),
        'PrismaClientKnownRequestError P2011 23502 NullConstraintViolation table=Transaction',
      ],
      [
        'a name that is not one, left out',
        prismaError('P2022', SECRET, {
          kind: SECRET,
          table: `a\n${SECRET}`,
          column: SECRET,
          constraint: { index: SECRET, fields: [SECRET] },
        }),
        'PrismaClientKnownRequestError P2022 table=Transaction',
      ],
      [
        // P2010 says only that a raw query failed
        'a raw query with the database down, with its reason',
        prismaError('P2010', SECRET, {
          kind: 'DatabaseNotReachable',
          host: SECRET,
          port: 5432,
        }),
        'PrismaClientKnownRequestError P2010 DatabaseNotReachable table=Transaction',
      ],
      [
        'a Prisma error that is not from the database',
        new Prisma.PrismaClientKnownRequestError(SECRET, {
          code: 'P2028',
          clientVersion: Prisma.prismaVersion.client,
        }),
        'PrismaClientKnownRequestError P2028',
      ],
      [
        'a query Prisma refuses, whose message has the values',
        new Prisma.PrismaClientValidationError(`\nnotes: "${SECRET}"`, {
          clientVersion: Prisma.prismaVersion.client,
        }),
        'PrismaClientValidationError',
      ],
    ])(
      'should have the type and the stack of %s, never the message',
      (_, exception, type) => {
        filter.catch(exception, host);

        expect(error.mock.calls).toEqual([
          [
            `500 INTERNAL_ERROR POST ${PATH} ${type}`,
            expect.stringMatching(
              /^ {4}at .*all-exceptions\.filter\.spec\.ts:\d+:\d+/,
            ),
          ],
        ]);
        expect(logged()).not.toContain(SECRET);
      },
    );

    it('should have the code and the stack of a 5xx thrown on purpose', () => {
      filter.catch(new BadGatewayException(SECRET, 'SCIENCE_TIMEOUT'), host);

      expect(error.mock.calls).toEqual([
        [
          `502 SCIENCE_TIMEOUT POST ${PATH} BadGatewayException`,
          expect.stringMatching(/^ {4}at /),
        ],
      ]);
      expect(logged()).not.toContain(SECRET);
    });

    /** An error whose stack was written before the change. */
    const changed = (original: string, change: object) => {
      const exception = new Error(original);
      expect(exception.stack).toContain(original);
      return Object.assign(exception, change);
    };

    it.each([
      ['another message', changed(SECRET, { message: 'other' })],
      ['an empty message', changed(SECRET, { message: '' })],
      ['a shorter message', changed(`a ${SECRET}`, { message: 'a' })],
      [
        'a message that is not a text',
        changed(SECRET, { message: { text: SECRET } }),
      ],
      ['no stack', changed(SECRET, { stack: undefined })],
    ])('should have no stack for an error left with %s', (_, exception) => {
      filter.catch(exception, host);

      expect(error.mock.calls).toEqual([
        [`500 INTERNAL_ERROR POST ${PATH} Error`],
      ]);
    });

    it('should stop at the first line of the stack that is not a call', () => {
      const exception = new Error(SECRET);
      exception.stack += `\nCaused by: ${SECRET}\n    at ${SECRET}`;
      filter.catch(exception, host);

      expect(error.mock.calls[0][1]).toMatch(/^ {4}at /);
      expect(logged()).not.toContain(SECRET);
    });

    it.each([
      ['a text', SECRET, 'string'],
      ['an object', { message: SECRET, stack: SECRET }, 'object'],
      ['undefined', undefined, 'undefined'],
    ])('should have only the type of %s', (_, exception, type) => {
      filter.catch(exception, host);

      expect(error.mock.calls).toEqual([
        [`500 INTERNAL_ERROR POST ${PATH} (not an Error: ${type})`],
      ]);
    });
  });
});

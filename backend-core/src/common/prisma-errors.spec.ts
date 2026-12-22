import { Prisma } from '@prisma/client';
import {
  fieldNamed,
  isRecordMissing,
  isUniqueConflict,
  sqlStateOf,
  uniqueFieldsOf,
} from './prisma-errors.js';

/** A Prisma error as the PostgreSQL driver adapter of Prisma 7 reports it. */
const prismaError = (code: string, meta: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('message', {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta,
  });

const adapterMeta = (
  cause: Record<string, unknown>,
  modelName = 'Account',
) => ({
  modelName,
  driverAdapterError: { name: 'DriverAdapterError', cause },
});

describe('sqlStateOf', () => {
  it('reads the SQLSTATE the driver adapter reports', () => {
    const error = prismaError('P2003', adapterMeta({ originalCode: '23503' }));
    expect(sqlStateOf(error)).toBe('23503');
  });

  it('is undefined for an error that did not come from the database', () => {
    expect(sqlStateOf(prismaError('P2025', {}))).toBeUndefined();
    expect(
      sqlStateOf(prismaError('P2002', adapterMeta({ originalCode: 42 }))),
    ).toBeUndefined();
  });
});

describe('isUniqueConflict', () => {
  const taken = (code = 'P2002') =>
    prismaError(
      code,
      adapterMeta({ constraint: { index: 'Account_userId_nameKey_key' } }),
    );

  it('is true only for that constraint of that model', () => {
    expect(isUniqueConflict(taken(), 'Account', 'userId, nameKey')).toBe(true);
    expect(isUniqueConflict(taken(), 'Payee', 'userId, nameKey')).toBe(false);
    expect(isUniqueConflict(taken(), 'Account', 'id')).toBe(false);
  });

  it('is false for another error', () => {
    expect(isUniqueConflict(taken('P2003'), 'Account', 'userId, nameKey')).toBe(
      false,
    );
    expect(isUniqueConflict(new Error('x'), 'Account', 'id')).toBe(false);
  });
});

describe('isRecordMissing', () => {
  it('is true only for a P2025', () => {
    expect(isRecordMissing(prismaError('P2025', {}))).toBe(true);
    expect(isRecordMissing(prismaError('P2002', {}))).toBe(false);
    expect(isRecordMissing(new Error('x'))).toBe(false);
  });
});

describe('uniqueFieldsOf', () => {
  it('reads the fields from the name of the index', () => {
    const error = prismaError(
      'P2002',
      adapterMeta({ constraint: { index: 'Account_userId_nameKey_key' } }),
    );
    expect(uniqueFieldsOf(error)).toBe('userId, nameKey');
  });

  it('answers id for the primary key', () => {
    const error = prismaError(
      'P2002',
      adapterMeta({ constraint: { index: 'Account_pkey' } }),
    );
    expect(uniqueFieldsOf(error)).toBe('id');
  });

  it('prefers the fields or the target when Prisma gives them', () => {
    expect(
      uniqueFieldsOf(
        prismaError(
          'P2002',
          adapterMeta({ constraint: { fields: ['userId', 'nameKey'] } }),
        ),
      ),
    ).toBe('userId, nameKey');
    expect(uniqueFieldsOf(prismaError('P2002', { target: ['a', 'b'] }))).toBe(
      'a, b',
    );
    expect(uniqueFieldsOf(prismaError('P2002', { target: 'a_b_key' }))).toBe(
      'a_b_key',
    );
  });

  it('gives an index named otherwise as it is, and undefined with none', () => {
    expect(
      uniqueFieldsOf(
        prismaError('P2002', adapterMeta({ constraint: { index: 'custom' } })),
      ),
    ).toBe('custom');
    expect(uniqueFieldsOf(prismaError('P2002', {}))).toBeUndefined();
  });
});

describe('fieldNamed', () => {
  it('completes a field name that Prisma cut to fit 63 characters', () => {
    expect(fieldNamed('ImportTemplateCategoryMapping', 'bankCategor')).toBe(
      'bankCategory',
    );
  });

  it('keeps a whole field name, a piece shared by two fields, and an unknown model', () => {
    expect(fieldNamed('Account', 'nameKey')).toBe('nameKey');
    expect(fieldNamed('Account', 'name')).toBe('name');
    expect(fieldNamed('Unknown', 'x')).toBe('x');
  });
});

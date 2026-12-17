import { Prisma } from '@prisma/client';
import {
  isRowLockBusy,
  ROW_LOCK_TIMEOUT_MS,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from './row-lock.js';

/** A Prisma error as the PostgreSQL driver adapter of Prisma 7 reports it. */
const prismaError = (code: string, sqlState?: string) =>
  new Prisma.PrismaClientKnownRequestError('message', {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta: sqlState
      ? {
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: { originalCode: sqlState },
          },
        }
      : {},
  });

describe('row lock', () => {
  it('times out the lock wait well before the transaction', () => {
    expect(ROW_LOCK_TIMEOUT_MS).toBeLessThan(
      ROW_LOCK_TRANSACTION_OPTIONS.timeout / 2,
    );
  });

  it('sets lock_timeout for the transaction only, with the value as a parameter', () => {
    const sql = setLockTimeout();
    expect(sql.text).toBe("SELECT set_config('lock_timeout', $1, true)");
    expect(sql.values).toEqual([`${ROW_LOCK_TIMEOUT_MS}ms`]);
  });

  describe('isRowLockBusy', () => {
    it('is true when the lock wait ran out (55P03)', () => {
      expect(isRowLockBusy(prismaError('P2010', '55P03'))).toBe(true);
    });

    it('is true when the transaction could not start or finish in time (P2028)', () => {
      expect(isRowLockBusy(prismaError('P2028'))).toBe(true);
    });

    it('is true when the database aborted the transaction to break a deadlock (40P01, P2034)', () => {
      // From raw SQL (P2010), from a model query (the SQLSTATE behind any
      // code), and as Prisma reports a write conflict or a deadlock (P2034).
      expect(isRowLockBusy(prismaError('P2010', '40P01'))).toBe(true);
      expect(isRowLockBusy(prismaError('P2034', '40P01'))).toBe(true);
      expect(isRowLockBusy(prismaError('P2034'))).toBe(true);
    });

    it('is false for any other error', () => {
      expect(isRowLockBusy(prismaError('P2010', '23505'))).toBe(false);
      expect(isRowLockBusy(prismaError('P2025'))).toBe(false);
      expect(isRowLockBusy(new Error('55P03'))).toBe(false);
    });
  });
});

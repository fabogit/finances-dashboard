import { Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RequestContext } from '../../request-context/request-context.js';
import {
  AccountBusyError,
  AccountMissingError,
  AccountNameTakenError,
} from './accounts.errors.js';
import { AccountsRepository } from './accounts.repository.js';

/** A Prisma error as the PostgreSQL driver adapter of Prisma 7 reports it. */
const prismaError = (code: string, meta: Record<string, unknown> = {}) =>
  new Prisma.PrismaClientKnownRequestError('message', {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta,
  });

/** A repository whose `account.update` fails with `error`. */
const failingUpdate = (error: Error) =>
  new AccountsRepository(
    {
      account: { update: () => Promise.reject(error) },
    } as unknown as PrismaService,
    { get: () => 'user' } as unknown as ClsService<RequestContext>,
  );

describe('AccountsRepository.update', () => {
  it('turns a unique violation on the name key into AccountNameTakenError', async () => {
    const error = prismaError('P2002', {
      modelName: 'Account',
      driverAdapterError: {
        cause: { constraint: { index: 'Account_userId_nameKey_key' } },
      },
    });
    await expect(
      failingUpdate(error).update('id', { name: 'A' }),
    ).rejects.toBeInstanceOf(AccountNameTakenError);
  });

  it('turns a row gone since the check (P2025) into AccountMissingError', async () => {
    await expect(
      failingUpdate(prismaError('P2025')).update('id', { name: 'A' }),
    ).rejects.toBeInstanceOf(AccountMissingError);
  });

  it('lets any other error through', async () => {
    const error = prismaError('P2003');
    await expect(failingUpdate(error).update('id', { name: 'A' })).rejects.toBe(
      error,
    );
  });
});

describe('AccountsRepository.withLockedAccounts', () => {
  /** A repository whose `$transaction` fails with `error`. */
  const failingTransaction = (error: Error) =>
    new AccountsRepository(
      {
        $transaction: () => Promise.reject(error),
      } as unknown as PrismaService,
      { get: () => 'user' } as unknown as ClsService<RequestContext>,
    );
  const lock = (repository: AccountsRepository) =>
    repository.withLockedAccounts(['id'], () => Promise.resolve());

  it('turns a transaction that could not start or finish in time (P2028) into AccountBusyError', async () => {
    await expect(
      lock(failingTransaction(prismaError('P2028'))),
    ).rejects.toBeInstanceOf(AccountBusyError);
  });

  it('turns a lock wait that ran out (55P03) into AccountBusyError', async () => {
    const error = prismaError('P2010', {
      driverAdapterError: { cause: { originalCode: '55P03' } },
    });
    await expect(lock(failingTransaction(error))).rejects.toBeInstanceOf(
      AccountBusyError,
    );
  });

  it('turns a deadlock the database broke (40P01) into AccountBusyError', async () => {
    const error = prismaError('P2010', {
      driverAdapterError: { cause: { originalCode: '40P01' } },
    });
    await expect(lock(failingTransaction(error))).rejects.toBeInstanceOf(
      AccountBusyError,
    );
  });

  it('lets any other error through', async () => {
    const error = prismaError('P2010', {
      driverAdapterError: { cause: { originalCode: '23505' } },
    });
    await expect(lock(failingTransaction(error))).rejects.toBe(error);
  });
});

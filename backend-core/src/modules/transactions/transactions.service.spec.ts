import { HttpException } from '@nestjs/common';
import { Transaction } from '@prisma/client';
import { AccountState } from '../accounts/account-lock.js';
import { AccountMissingError } from '../accounts/accounts.errors.js';
import { RulesService } from '../rules/rules.service.js';
import {
  LockedLedger,
  TransactionsRepository,
} from './transactions.repository.js';
import { TransactionsService } from './transactions.service.js';
import { testId } from '../../../test/support/ids.js';

const ROW_ID = testId('transaction');
const CHECKING = testId('checking');
const DEPOSIT = testId('deposit');

const account = (id: string): AccountState => ({
  id,
  isOnBudget: true,
  closedAt: null,
  startingBalance: { id: `start of ${id}`, amount: 0, date: '2026-01-01' },
});

/**
 * A repository with one REGULAR transaction, which under the lock is always on
 * Deposit: `accountsOf` says which account the write locks at each attempt.
 */
function fakeRepository() {
  const row = {
    id: ROW_ID,
    accountId: DEPOSIT,
    kind: 'REGULAR',
    date: new Date('2026-10-05'),
    amount: -5000,
    transferId: null,
  } as Transaction;
  const ledger = {
    find: vi.fn(() => Promise.resolve(row)),
    update: vi.fn(() => Promise.resolve(row)),
    remove: vi.fn(() => Promise.resolve()),
  };
  const repository = {
    accountsOf: vi.fn((): Promise<string[] | null> =>
      Promise.resolve([CHECKING]),
    ),
    withLocked: vi.fn(
      <T>(
        ids: string[],
        work: (ledger: LockedLedger, accounts: AccountState[]) => Promise<T>,
      ) => work(ledger as unknown as LockedLedger, ids.map(account)),
    ),
  };
  const service = new TransactionsService(
    repository as unknown as TransactionsRepository,
    {} as RulesService,
  );
  return { ledger, repository, service };
}

/** The status and the code of an HTTP exception a call rejects with. */
const failure = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof HttpException)) throw error;
  return {
    status: error.getStatus(),
    error: (error.getResponse() as { error: string }).error,
  };
};

// The loop that starts a write again when the accounts it locked are no longer
// those of the transaction (D-144). The first restart is tested on the
// database (transactions-concurrency); a second change is a race of three
// writes, set here by hand.
describe('TransactionsService, a write on a transaction', () => {
  it('starts again once, under the lock of the accounts it has now', async () => {
    const { ledger, repository, service } = fakeRepository();
    repository.accountsOf
      .mockResolvedValueOnce([CHECKING])
      .mockResolvedValueOnce([DEPOSIT]);

    await service.remove(ROW_ID);

    expect(repository.withLocked.mock.calls.map(([ids]) => ids)).toEqual([
      [CHECKING],
      [DEPOSIT],
    ]);
    expect(ledger.remove).toHaveBeenCalledExactlyOnceWith([ROW_ID]);
  });

  it('answers ACCOUNT_BUSY, writing nothing, when the accounts change a second time', async () => {
    const { ledger, repository, service } = fakeRepository();

    expect(await failure(service.remove(ROW_ID))).toEqual({
      status: 503,
      error: 'ACCOUNT_BUSY',
    });
    expect(repository.withLocked).toHaveBeenCalledTimes(2);
    expect(ledger.remove).not.toHaveBeenCalled();
  });

  it('answers ACCOUNT_BUSY when a locked account is gone a second time', async () => {
    const { ledger, repository, service } = fakeRepository();
    repository.withLocked.mockImplementation(() =>
      Promise.reject(new AccountMissingError([CHECKING])),
    );

    expect(await failure(service.update(ROW_ID, { notes: 'Rent' }))).toEqual({
      status: 503,
      error: 'ACCOUNT_BUSY',
    });
    expect(repository.withLocked).toHaveBeenCalledTimes(2);
    expect(ledger.update).not.toHaveBeenCalled();
  });
});

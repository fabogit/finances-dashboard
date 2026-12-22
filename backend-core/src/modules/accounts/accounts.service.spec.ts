import { HttpException } from '@nestjs/common';
import { Account } from '@prisma/client';
import { FixedClock } from '../../common/clock.js';
import { AccountMissingError } from './accounts.errors.js';
import { AccountsRepository, LockedAccount } from './accounts.repository.js';
import { AccountsService } from './accounts.service.js';

const ACCOUNT_ID = '7d1c4a52-0b7e-4f3e-9a51-2a8c3f0e6b11';
/** An account with the other side of a transfer of ACCOUNT_ID. */
const OTHER_ID = '0c9a2d4e-5f61-4b7a-8c3d-9e0f1a2b3c4d';

/** What a forced deletion of ACCOUNT_ID with one transfer finds under the lock. */
const ONE_TRANSFER = {
  transactions: 2,
  counterparts: 1,
  counterpartAccountIds: [OTHER_ID],
};

/** A repository that answers what the test sets, with no database. */
function fakeRepository(overrides: Partial<LockedAccount> = {}) {
  const account: Account = {
    id: ACCOUNT_ID,
    userId: '3f2b8c1a-6d4e-4b7a-9c05-1e8f7a2d5b90',
    name: 'Fineco',
    nameKey: 'fineco',
    type: 'CHECKING',
    isOnBudget: true,
    currency: 'EUR',
    institution: null,
    defaultImportTemplateId: null,
    closedAt: null,
    createdAt: new Date('2026-03-01T10:00:00.000Z'),
    updatedAt: new Date('2026-03-01T10:00:00.000Z'),
  };
  const startingBalance = { amount: 100000, date: '2026-03-01' };
  const locked: LockedAccount = {
    id: account.id,
    closedAt: null,
    startingBalance,
    balanceAt: () => Promise.resolve(100000),
    earliestTransactionBefore: () => Promise.resolve(null),
    updateStartingBalance: () => Promise.resolve(),
    addAdjustment: (amount, date) =>
      Promise.resolve({ id: 'adjustment', amount, date }),
    state: {
      id: account.id,
      isOnBudget: true,
      closedAt: null,
      startingBalance: { id: 'start', ...startingBalance },
    },
    hasTransactions: () => Promise.resolve(false),
    hasTransactionsAfter: () => Promise.resolve(false),
    pairWriter: {
      create: () => Promise.reject(new Error('not used')),
      update: () => Promise.reject(new Error('not used')),
      categoryExists: () => Promise.resolve(true),
      accountName: () => Promise.resolve('Fineco'),
    },
    close: () => Promise.resolve(),
    reopen: () => Promise.resolve(),
    forcedDeletion: () =>
      Promise.resolve({
        transactions: 0,
        counterparts: 0,
        counterpartAccountIds: [],
      }),
    removeForced: () => Promise.resolve(),
    goalNames: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    ...overrides,
  };
  const repository = {
    userTimeZone: vi.fn(() => Promise.resolve('Europe/Rome')),
    findById: vi.fn(() => Promise.resolve({ account, startingBalance })),
    findWithBalance: vi.fn(() =>
      Promise.resolve({ account, startingBalance, balance: 100000 }),
    ),
    history: vi.fn((): Promise<{ date: string; balance: number }[]> =>
      Promise.resolve([{ date: '2026-03-01', balance: 100000 }]),
    ),
    counterpartAccountIds: vi.fn((): Promise<string[]> => Promise.resolve([])),
    withLockedAccounts: vi.fn(
      <T>(ids: string[], work: (a: LockedAccount[]) => Promise<T>) =>
        work(
          ids.map((id) =>
            id === account.id
              ? locked
              : { ...locked, id, state: { ...locked.state, id } },
          ),
        ),
    ),
    withLockedAccount: vi.fn(
      <T>(_id: string, work: (a: LockedAccount) => Promise<T>) => work(locked),
    ),
  };
  return repository;
}

const serviceWith = (
  repository: ReturnType<typeof fakeRepository>,
  now = '2026-11-09T23:30:00.000Z',
) =>
  new AccountsService(
    repository as unknown as AccountsRepository,
    new FixedClock(new Date(now)),
  );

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

describe('AccountsService', () => {
  it("takes today from the clock in the user's time zone (D-30)", async () => {
    // 23:30 UTC on 9 November is the 10th in Rome.
    expect(await serviceWith(fakeRepository()).today()).toBe('2026-11-10');
  });

  it('runs the history from the starting balance to today by default', async () => {
    const repository = fakeRepository();

    const history = await serviceWith(repository).history(ACCOUNT_ID, {});

    expect(history).toMatchObject({ from: '2026-03-01', to: '2026-11-10' });
    expect(repository.history).toHaveBeenCalledWith(
      ACCOUNT_ID,
      '2026-03-01',
      '2026-11-10',
    );
  });

  it('answers 404 to the history of an account deleted after it was found', async () => {
    const repository = fakeRepository();
    repository.history.mockResolvedValue([]);

    expect(
      await failure(serviceWith(repository).history(ACCOUNT_ID, {})),
    ).toEqual({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
  });

  it('refuses a confirmation on a closed account before computing anything', async () => {
    const balanceAt = vi.fn(() => Promise.resolve(0));
    const repository = fakeRepository({ closedAt: '2026-11-01', balanceAt });

    expect(
      await failure(
        serviceWith(repository).setBalance(ACCOUNT_ID, { balance: 0 }),
      ),
    ).toEqual({ status: 409, error: 'ACCOUNT_CLOSED' });
    expect(balanceAt).not.toHaveBeenCalled();
  });

  it('writes no adjustment when there is no difference (BAL-4)', async () => {
    const addAdjustment = vi.fn();
    const repository = fakeRepository({ addAdjustment });

    const result = await serviceWith(repository).setBalance(ACCOUNT_ID, {
      balance: 100000,
      date: '2026-10-31',
    });

    expect(result).toMatchObject({ difference: 0, adjustment: null });
    expect(addAdjustment).not.toHaveBeenCalled();
  });

  it('refuses a difference past the amount of a transaction', async () => {
    const repository = fakeRepository({
      balanceAt: () => Promise.resolve(-1),
    });

    expect(
      await failure(
        serviceWith(repository).setBalance(ACCOUNT_ID, {
          balance: 2_147_483_647,
          date: '2026-10-31',
        }),
      ),
    ).toEqual({ status: 422, error: 'ADJUSTMENT_OUT_OF_RANGE' });
  });

  it('checks the transactions before the new date only when the date moves (D-65)', async () => {
    const earliestTransactionBefore = vi.fn(() => Promise.resolve(null));
    const repository = fakeRepository({ earliestTransactionBefore });

    await serviceWith(repository).updateStartingBalance(ACCOUNT_ID, {
      amount: 5,
    });
    expect(earliestTransactionBefore).not.toHaveBeenCalled();

    await serviceWith(repository).updateStartingBalance(ACCOUNT_ID, {
      date: '2026-02-01',
    });
    expect(earliestTransactionBefore).toHaveBeenCalledWith('2026-02-01');
  });

  it('refuses to close an account whose balance does not fit in the amount of a transaction (D-59)', async () => {
    const close = vi.fn(() => Promise.resolve());
    const repository = fakeRepository({
      balanceAt: () => Promise.resolve(-2_147_483_648),
      close,
    });

    expect(
      await failure(
        serviceWith(repository).close(ACCOUNT_ID, {
          transferAccountId: '0c9a2d4e-5f61-4b7a-8c3d-9e0f1a2b3c4d',
        }),
      ),
    ).toEqual({ status: 409, error: 'CLOSING_BALANCE_OUT_OF_RANGE' });
    expect(close).not.toHaveBeenCalled();
  });

  describe('forced deletion (D-80, D-144)', () => {
    it('starts again once when a transfer appeared before the lock was taken, locking its account too', async () => {
      const removeForced = vi.fn(() => Promise.resolve());
      const repository = fakeRepository({
        forcedDeletion: () => Promise.resolve(ONE_TRANSFER),
        removeForced,
      });
      repository.counterpartAccountIds
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([OTHER_ID]);

      expect(await serviceWith(repository).removeForced(ACCOUNT_ID)).toEqual(
        ONE_TRANSFER,
      );
      expect(repository.withLockedAccounts).toHaveBeenLastCalledWith(
        [ACCOUNT_ID, OTHER_ID],
        expect.any(Function),
      );
      expect(removeForced).toHaveBeenCalledTimes(1);
    });

    it('does not start again when a transfer went away meanwhile: it holds every lock it needs', async () => {
      const removeForced = vi.fn(() => Promise.resolve());
      const none = {
        transactions: 1,
        counterparts: 0,
        counterpartAccountIds: [],
      };
      const repository = fakeRepository({
        forcedDeletion: () => Promise.resolve(none),
        removeForced,
      });
      repository.counterpartAccountIds.mockResolvedValue([OTHER_ID]);

      expect(await serviceWith(repository).removeForced(ACCOUNT_ID)).toEqual(
        none,
      );
      expect(repository.withLockedAccounts).toHaveBeenCalledTimes(1);
      expect(removeForced).toHaveBeenCalledTimes(1);
    });

    it('starts again once when the account of another side is gone meanwhile', async () => {
      const repository = fakeRepository();
      const lockAll = repository.withLockedAccounts.getMockImplementation()!;
      repository.withLockedAccounts.mockImplementationOnce(() =>
        Promise.reject(new AccountMissingError([OTHER_ID])),
      );
      repository.withLockedAccounts.mockImplementation(lockAll);

      await serviceWith(repository).removeForced(ACCOUNT_ID);

      expect(repository.withLockedAccounts).toHaveBeenCalledTimes(2);
    });

    it('answers ACCOUNT_BUSY, writing nothing, when the accounts change a second time', async () => {
      const removeForced = vi.fn(() => Promise.resolve());
      const repository = fakeRepository({
        forcedDeletion: () => Promise.resolve(ONE_TRANSFER),
        removeForced,
      });

      expect(
        await failure(serviceWith(repository).removeForced(ACCOUNT_ID)),
      ).toEqual({ status: 503, error: 'ACCOUNT_BUSY' });
      expect(repository.counterpartAccountIds).toHaveBeenCalledTimes(2);
      expect(removeForced).not.toHaveBeenCalled();
    });

    it('answers 404 at once when the account itself is gone', async () => {
      const repository = fakeRepository();
      repository.withLockedAccounts.mockImplementation(() =>
        Promise.reject(new AccountMissingError([ACCOUNT_ID])),
      );

      expect(
        await failure(serviceWith(repository).removeForced(ACCOUNT_ID)),
      ).toEqual({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
      expect(repository.withLockedAccounts).toHaveBeenCalledTimes(1);
    });
  });
});

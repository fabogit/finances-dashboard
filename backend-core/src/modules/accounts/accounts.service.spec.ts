import { HttpException } from '@nestjs/common';
import { Account } from '@prisma/client';
import { FixedClock } from '../../common/clock.js';
import { AccountsRepository, LockedAccount } from './accounts.repository.js';
import { AccountsService } from './accounts.service.js';

const ACCOUNT_ID = '7d1c4a52-0b7e-4f3e-9a51-2a8c3f0e6b11';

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
    goalNames: () => Promise.resolve([]),
    remove: () => Promise.resolve(),
    ...overrides,
  };
  const repository = {
    userTimeZone: vi.fn(() => Promise.resolve('Europe/Rome')),
    findById: vi.fn(() => Promise.resolve({ account, startingBalance })),
    balanceAt: vi.fn(() => Promise.resolve(100000)),
    history: vi.fn(() => Promise.resolve([])),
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
});

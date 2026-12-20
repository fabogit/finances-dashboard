import { Inject, Injectable } from '@nestjs/common';
import { Account, AccountType, Prisma } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  CalendarDate,
  fromDbDate,
  toDbDate,
} from '../../common/calendar-date.js';
import { sumToCents } from '../../common/money.schema.js';
import { uniqueFieldsOf } from '../../common/prisma-errors.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { StartingBalance } from './account.mapper.js';
import {
  AccountLock,
  AccountState,
  ScopedTransaction,
} from './account-lock.js';
import {
  AccountMissingError,
  AccountNameTakenError,
} from './accounts.errors.js';
import type { PairWriter } from '../transactions/transfer-pair.js';
import type { ForcedDeletion } from './dto/account-response.dto.js';

/** An account with its starting balance. */
export interface AccountWithStart {
  account: Account;
  startingBalance: StartingBalance;
}

/**
 * An account held under its lock, inside the database transaction that took
 * it: what a write that depends on the balance or on the dates of the
 * account's transactions reads and writes. Another such write on the same
 * account waits until this one commits, then reads what it wrote.
 */
export interface LockedAccount {
  id: string;
  closedAt: CalendarDate | null;
  startingBalance: StartingBalance;
  /** The state AccountLock read, for the rules of a transfer (transfer-pair.ts). */
  state: AccountState;
  /** The balance at a date, as `AccountsRepository.balanceAt`. */
  balanceAt(date: CalendarDate): Promise<number>;
  /** The earliest date of a transaction other than the starting balance before `date`. */
  earliestTransactionBefore(date: CalendarDate): Promise<CalendarDate | null>;
  updateStartingBalance(change: {
    amount?: number;
    date?: CalendarDate;
  }): Promise<void>;
  /** Writes an `ADJUSTMENT`, with no category and no payee (D-69). */
  addAdjustment(amount: number, date: CalendarDate): Promise<Adjustment>;
  /** Whether the account has a transaction other than its starting balance. */
  hasTransactions(): Promise<boolean>;
  /** Whether the account has a transaction dated after `date`, of any kind. */
  hasTransactionsAfter(date: CalendarDate): Promise<boolean>;
  /**
   * The writes of a transfer on the transaction that holds the lock, for the
   * closing transfer (writeTransferPair, D-70); its accounts must be locked.
   */
  pairWriter: PairWriter;
  /** Sets `closedAt` (D-63). */
  close(date: CalendarDate): Promise<void>;
  /** Sets `closedAt` back to null (D-81). */
  reopen(): Promise<void>;
  /**
   * The names of the savings goals on the account, archived ones included,
   * by name (D-106): read under the lock, so a goal written meanwhile waits
   * on the foreign key and then finds the account gone.
   */
  goalNames(): Promise<string[]>;
  /**
   * Deletes the account with its transactions; the rules that reference it
   * lose those references by the cascade of their foreign keys (D-91).
   */
  remove(): Promise<void>;
  /** What a forced deletion of the account deletes and converts, read under the lock. */
  forcedDeletion(): Promise<ForcedDeletion>;
  /**
   * Deletes the account by force (D-80): the other sides of its transfers
   * become `REGULAR`, with no transfer and their category unchanged, as in
   * Actual Budget; then the account goes with its transactions, as `remove`.
   * The accounts of those other sides must be locked too.
   */
  removeForced(): Promise<void>;
}

/** An `ADJUSTMENT` transaction as written. */
export interface Adjustment {
  id: string;
  amount: number;
  date: CalendarDate;
}

/** What opening an account writes. */
export interface NewAccount {
  name: string;
  nameKey: string;
  type: AccountType;
  isOnBudget: boolean;
  currency: string;
  institution: string | null;
  startingBalance: StartingBalance;
}

/**
 * The accounts and their balances in the database. The only class of the
 * module that talks to Prisma: it holds no rule and throws no HTTP error.
 * Every model query goes through the scoped client, which adds the user of
 * the request context (D-48); a create names `userId` only because Prisma's
 * types ask for it, and the extension sets it anyway. Raw SQL, which the
 * extension does not see, reads the user from the context and filters on it
 * here, and each raw query has its own isolation test (D-130).
 */
@Injectable()
export class AccountsRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
    /** The account lock, the provider AccountsModule exports (D-144). */
    private readonly lock: AccountLock,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new MissingUserContextError('Account', operation);
    return userId;
  }

  /** The time zone of the user, which decides "today" (D-30). */
  async userTimeZone(): Promise<string> {
    // The extension limits `User` to the row of the user in the context (D-136).
    const user = await this.prisma.user.findFirstOrThrow({
      select: { timeZone: true },
    });
    return user.timeZone;
  }

  /**
   * Writes the account and its `STARTING_BALANCE` transaction in one database
   * transaction, with no category and no payee (D-65, D-69). Two creates, not
   * a nested one, which the extension refuses (D-130). Throws
   * `AccountNameTakenError` when the name key is taken (D-110).
   */
  async create(input: NewAccount): Promise<AccountWithStart> {
    const userId = this.userId('create');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const account = await tx.account.create({
          data: {
            userId,
            name: input.name,
            nameKey: input.nameKey,
            type: input.type,
            isOnBudget: input.isOnBudget,
            currency: input.currency,
            institution: input.institution,
          },
        });
        const start = await tx.transaction.create({
          data: {
            userId,
            accountId: account.id,
            kind: 'STARTING_BALANCE',
            date: toDbDate(input.startingBalance.date),
            amount: input.startingBalance.amount,
          },
        });
        return {
          account,
          startingBalance: {
            amount: start.amount,
            date: fromDbDate(start.date),
          },
        };
      });
    } catch (error) {
      if (isNameKeyConflict(error)) throw new AccountNameTakenError();
      throw error;
    }
  }

  /**
   * Changes the descriptive fields of an account the user has. Throws
   * `AccountNameTakenError` when the new name key is taken (D-110), and
   * `AccountMissingError` when the account is gone.
   */
  async update(
    id: string,
    data: {
      name?: string;
      nameKey?: string;
      type?: AccountType;
      institution?: string | null;
    },
  ): Promise<void> {
    try {
      await this.prisma.account.update({ where: { id }, data });
    } catch (error) {
      if (isNameKeyConflict(error)) throw new AccountNameTakenError();
      // Deleted between the service's check and this write (#134).
      if (isRecordMissing(error)) throw new AccountMissingError();
      throw error;
    }
  }

  /** The account with its starting balance, or null if the user has no such account. */
  async findById(id: string): Promise<AccountWithStart | null> {
    const account = await this.prisma.account.findUnique({ where: { id } });
    if (!account) return null;
    const start = await this.prisma.transaction.findFirstOrThrow({
      where: { accountId: id, kind: 'STARTING_BALANCE' },
      select: { amount: true, date: true },
    });
    return {
      account,
      startingBalance: { amount: start.amount, date: fromDbDate(start.date) },
    };
  }

  /**
   * Runs `work` in a database transaction that first locks the row of the
   * account (`SELECT … FOR UPDATE`): the account lock. Every write that reads
   * the balance or the dates of an account's transactions before writing one
   * takes it, so that two such writes on one account run one after the other
   * (balances.md § Concurrent writes). The single-account case of
   * `withLockedAccounts`.
   */
  async withLockedAccount<T>(
    id: string,
    work: (account: LockedAccount) => Promise<T>,
  ): Promise<T> {
    return this.withLockedAccounts([id], ([account]) => work(account));
  }

  /**
   * Runs `work` under the lock of every account in `ids`, in one query and in
   * order of id (D-139), through AccountLock: `work` gets the accounts in the
   * order of `ids`, with the operations of this module. AccountMissingError
   * when any is missing, AccountBusyError when the lock is not taken in time.
   */
  async withLockedAccounts<T>(
    ids: string[],
    work: (accounts: LockedAccount[]) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('lock');
    return this.lock.run(ids, (tx, accounts) =>
      work(accounts.map((account) => lockedAccount(tx, userId, account))),
    );
  }

  /**
   * The accounts of the other sides of the account's transfers, each once,
   * in order of id: the locks a forced deletion takes besides the account's.
   * Read before the lock, so the deletion reads them again under it.
   */
  async counterpartAccountIds(id: string): Promise<string[]> {
    return (await forcedDeletionOf(this.prisma, id)).counterpartAccountIds;
  }

  /** What a forced deletion would delete and convert, read without the lock: its preview. */
  forcedDeletion(id: string): Promise<ForcedDeletion> {
    return forcedDeletionOf(this.prisma, id);
  }

  /** The names of the savings goals on the account, as `LockedAccount.goalNames`, without the lock. */
  goalNames(id: string): Promise<string[]> {
    return goalNamesOf(this.prisma, id);
  }

  /** Every account of the user, by name ignoring case, with its starting balance. */
  async findAll(): Promise<AccountWithStart[]> {
    const accounts = await this.prisma.account.findMany({
      orderBy: { nameKey: 'asc' },
    });
    const starts = await this.prisma.transaction.findMany({
      where: { kind: 'STARTING_BALANCE' },
      select: { accountId: true, amount: true, date: true },
    });
    const startOf = new Map(
      starts.map((s) => [
        s.accountId,
        { amount: s.amount, date: fromDbDate(s.date) },
      ]),
    );
    return accounts.map((account) => {
      const startingBalance = startOf.get(account.id);
      if (!startingBalance) {
        throw new Error(`Account ${account.id} has no starting balance`);
      }
      return { account, startingBalance };
    });
  }

  /**
   * The balance of every account of the user at a date, by account id; an
   * account with no transaction up to that date is missing (its balance is 0).
   */
  async balancesAt(date: CalendarDate): Promise<Map<string, number>> {
    const sums = await this.prisma.transaction.groupBy({
      by: ['accountId'],
      where: { date: { lte: toDbDate(date) } },
      _sum: { amount: true },
    });
    return new Map(sums.map((s) => [s.accountId, sumToCents(s._sum.amount)]));
  }

  /**
   * The balance of an account at `from` and at each later date up to `to` on
   * which it has transactions: a cumulative sum by date, computed by the
   * database (balances.md § Balance at a date, ADR-0003). Raw SQL, for the
   * window function: it filters on the user of the context itself, so another
   * user's account has no rows (D-130).
   */
  async history(
    accountId: string,
    from: CalendarDate,
    to: CalendarDate,
  ): Promise<{ date: CalendarDate; balance: number }[]> {
    const userId = this.userId('history');
    const rows = await this.prisma.$queryRaw<{ date: Date; balance: bigint }[]>`
      WITH scoped AS (
        SELECT "date", "amount" FROM "Transaction"
        WHERE "userId" = ${userId}::uuid AND "accountId" = ${accountId}::uuid
      ),
      opening AS (
        SELECT COALESCE(SUM("amount"), 0)::bigint AS balance
        FROM scoped WHERE "date" <= ${from}::date
      ),
      daily AS (
        SELECT "date", SUM("amount") AS delta
        FROM scoped
        WHERE "date" > ${from}::date AND "date" <= ${to}::date
        GROUP BY "date"
      )
      SELECT ${from}::date AS "date", balance FROM opening
      UNION ALL
      SELECT "date",
        ((SELECT balance FROM opening) + SUM(delta) OVER (ORDER BY "date"))::bigint
      FROM daily
      ORDER BY "date"`;
    return rows.map((row) => ({
      date: fromDbDate(row.date),
      balance: sumToCents(row.balance),
    }));
  }

  /**
   * The balance of an account at a date: the sum of its transactions dated up
   * to that date, of every kind (balances.md § Balance at a date).
   */
  async balanceAt(accountId: string, date: CalendarDate): Promise<number> {
    const result = await this.prisma.transaction.aggregate({
      where: { accountId, date: { lte: toDbDate(date) } },
      _sum: { amount: true },
    });
    return sumToCents(result._sum.amount);
  }
}

/**
 * Whether a write failed on the unique name key of `Account`,
 * `(userId, nameKey)` (P2002), read as the exception filter reads it.
 */
function isNameKeyConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002' &&
    error.meta?.modelName === 'Account' &&
    uniqueFieldsOf(error) === 'userId, nameKey'
  );
}

/** Whether a write found no row to change (P2025). */
function isRecordMissing(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2025'
  );
}

/** The operations on one locked account, inside the transaction that holds its lock. */
function lockedAccount(
  tx: ScopedTransaction,
  userId: string,
  account: AccountState,
): LockedAccount {
  const { id, startingBalance: start } = account;
  return {
    id,
    closedAt: account.closedAt,
    startingBalance: { amount: start.amount, date: start.date },
    state: account,
    balanceAt: async (date) => {
      const result = await tx.transaction.aggregate({
        where: { accountId: id, date: { lte: toDbDate(date) } },
        _sum: { amount: true },
      });
      return sumToCents(result._sum.amount);
    },
    earliestTransactionBefore: async (date) => {
      const earliest = await tx.transaction.findFirst({
        where: {
          accountId: id,
          kind: { not: 'STARTING_BALANCE' },
          date: { lt: toDbDate(date) },
        },
        orderBy: { date: 'asc' },
        select: { date: true },
      });
      return earliest ? fromDbDate(earliest.date) : null;
    },
    addAdjustment: async (amount, date) => {
      const row = await tx.transaction.create({
        data: {
          userId,
          accountId: id,
          kind: 'ADJUSTMENT',
          amount,
          date: toDbDate(date),
        },
      });
      return { id: row.id, amount: row.amount, date: fromDbDate(row.date) };
    },
    hasTransactionsAfter: async (date) =>
      (await tx.transaction.count({
        where: { accountId: id, date: { gt: toDbDate(date) } },
        take: 1,
      })) > 0,
    pairWriter: pairWriter(tx, userId),
    close: async (date) => {
      await tx.account.update({
        where: { id },
        data: { closedAt: toDbDate(date) },
      });
    },
    reopen: async () => {
      await tx.account.update({ where: { id }, data: { closedAt: null } });
    },
    hasTransactions: async () =>
      (await tx.transaction.count({
        where: { accountId: id, kind: { not: 'STARTING_BALANCE' } },
        take: 1,
      })) > 0,
    goalNames: () => goalNamesOf(tx, id),
    forcedDeletion: () => forcedDeletionOf(tx, id),
    removeForced: async () => {
      // The foreign key of `transferId` restricts the deletion of either side
      // of a transfer: both links go before the rows (D-80).
      await tx.transaction.updateMany({
        where: counterpartsOf(id),
        data: { kind: 'REGULAR', transferId: null },
      });
      await tx.transaction.updateMany({
        where: { accountId: id, transferId: { not: null } },
        data: { transferId: null },
      });
      await tx.transaction.deleteMany({ where: { accountId: id } });
      await tx.account.delete({ where: { id } });
    },
    remove: async () => {
      // The foreign key of a transaction to its account restricts the
      // deletion: the transactions go first (D-80).
      await tx.transaction.deleteMany({ where: { accountId: id } });
      await tx.account.delete({ where: { id } });
    },
    updateStartingBalance: async (change) => {
      await tx.transaction.update({
        where: { id: start.id },
        data: {
          amount: change.amount,
          date: change.date === undefined ? undefined : toDbDate(change.date),
        },
      });
    },
  };
}

/** The scoped client, or a transaction of it: what the reads shared by both run on. */
type ScopedReader = Pick<ScopedTransaction, 'transaction' | 'savingsGoal'>;

/** The other sides, on other accounts, of the transfers of an account. */
function counterpartsOf(id: string): Prisma.TransactionWhereInput {
  return { accountId: { not: id }, transfer: { is: { accountId: id } } };
}

/** What a forced deletion of the account deletes and converts (D-80, L-Q14). */
async function forcedDeletionOf(
  client: ScopedReader,
  id: string,
): Promise<ForcedDeletion> {
  const transactions = await client.transaction.count({
    where: { accountId: id },
  });
  const counterparts = await client.transaction.findMany({
    where: counterpartsOf(id),
    select: { accountId: true },
  });
  return {
    transactions,
    counterparts: counterparts.length,
    // PostgreSQL answers a uuid in lower case: the order of the strings is
    // the order of the lock (D-139).
    counterpartAccountIds: [
      ...new Set(counterparts.map((row) => row.accountId)),
    ].sort(),
  };
}

/** The names of the savings goals on an account, archived ones included, by name (D-106). */
async function goalNamesOf(
  client: ScopedReader,
  id: string,
): Promise<string[]> {
  const goals = await client.savingsGoal.findMany({
    where: { accountId: id },
    select: { name: true },
    orderBy: { nameKey: 'asc' },
  });
  return goals.map((goal) => goal.name);
}

/**
 * The writes and reads of a transfer, on the transaction that holds the lock
 * of both its accounts: what writeTransferPair needs (transfer-pair.ts).
 */
function pairWriter(tx: ScopedTransaction, userId: string): PairWriter {
  return {
    create: (row) =>
      tx.transaction.create({
        data: {
          userId,
          accountId: row.accountId,
          kind: row.kind,
          date: toDbDate(row.date),
          amount: row.amount,
          categoryId: row.categoryId ?? null,
          payeeId: row.payeeId ?? null,
          notes: row.notes ?? null,
          transferId: row.transferId ?? null,
        },
      }),
    update: (id, change) =>
      tx.transaction.update({
        where: { id },
        data: {
          kind: change.kind,
          date: change.date === undefined ? undefined : toDbDate(change.date),
          amount: change.amount,
          categoryId: change.categoryId,
          payeeId: change.payeeId,
          notes: change.notes,
          transferId: change.transferId,
        },
      }),
    categoryExists: async (id) =>
      (await tx.category.findUnique({
        where: { id },
        select: { id: true },
      })) !== null,
    accountName: async (id) =>
      (
        await tx.account.findUniqueOrThrow({
          where: { id },
          select: { name: true },
        })
      ).name,
  };
}

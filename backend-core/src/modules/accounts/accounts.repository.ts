import { Inject, Injectable } from '@nestjs/common';
import { Account, AccountType, Prisma, TransactionKind } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import {
  CalendarDate,
  fromDbDate,
  toDbDate,
} from '../../common/calendar-date.js';
import { sumToCents } from '../../common/money.schema.js';
import {
  isForeignKeyViolation,
  isRecordMissing,
  isUniqueConflict,
  USER_NAME_KEY_FIELDS,
} from '../../common/prisma-errors.js';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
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
  AccountBusyError,
  AccountMissingError,
  AccountNameTakenError,
  DefaultTemplateMissingError,
} from './accounts.errors.js';
import {
  pairWriterOn,
  type PairWriter,
} from '../transactions/transfer-pair.js';
import type { ForcedDeletion } from './dto/account-response.dto.js';

/** An account with its starting balance. */
export interface AccountWithStart {
  account: Account;
  startingBalance: StartingBalance;
}

/** An account with its starting balance and its balance at a date. */
export interface AccountWithBalance extends AccountWithStart {
  balance: number;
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
  /** The balance at a date (balances.md § Balance at a date). */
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
 * Reads that go together, such as an account and its balance, see the database
 * at one moment: in PostgreSQL's default, READ COMMITTED, each query sees what
 * was committed when it started, so an account deleted between two of them
 * would show a balance of 0.
 */
const ONE_SNAPSHOT = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
};

/**
 * The accounts and their balances in the database. With AccountLock, the only
 * class of the module that talks to Prisma: it holds no rule and throws no
 * HTTP error.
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
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Account, operation);
    return userId;
  }

  /**
   * The time zone of the user, which decides "today" (D-30); null when the
   * user is not in the database, as before the seed creates it (D-48).
   */
  async userTimeZone(): Promise<string | null> {
    // The extension limits `User` to the row of the user in the context (D-136).
    const user = await this.prisma.user.findFirst({
      select: { timeZone: true },
    });
    return user?.timeZone ?? null;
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
            kind: TransactionKind.STARTING_BALANCE,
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
      if (
        isUniqueConflict(error, Prisma.ModelName.Account, USER_NAME_KEY_FIELDS)
      ) {
        throw new AccountNameTakenError();
      }
      throw error;
    }
  }

  /**
   * Changes the descriptive fields of an account the user has, or its default
   * import template. Throws `AccountNameTakenError` when the new name key is
   * taken (D-110), `AccountMissingError` when the account is gone,
   * `DefaultTemplateMissingError` when the user has no such template, which only
   * the foreign key can say while another request deletes it, and
   * `AccountBusyError` when it waited too long for the row of the account or
   * of the template.
   */
  async update(
    id: string,
    data: {
      name?: string;
      nameKey?: string;
      type?: AccountType;
      institution?: string | null;
      defaultImportTemplateId?: string | null;
    },
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(setLockTimeout());
        await tx.account.update({ where: { id }, data });
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (
        isUniqueConflict(error, Prisma.ModelName.Account, USER_NAME_KEY_FIELDS)
      ) {
        throw new AccountNameTakenError();
      }
      // Deleted between the service's check and this write (#134).
      if (isRecordMissing(error)) throw new AccountMissingError();
      // The template is the only reference this write can change.
      if (isForeignKeyViolation(error)) throw new DefaultTemplateMissingError();
      if (isRowLockBusy(error)) throw new AccountBusyError();
      throw error;
    }
  }

  /** The account with its starting balance, or null if the user has no such account. */
  async findById(id: string): Promise<AccountWithStart | null> {
    const account = await this.prisma.account.findUnique({ where: { id } });
    if (!account) return null;
    const start = await this.prisma.transaction.findFirst({
      where: { accountId: id, kind: TransactionKind.STARTING_BALANCE },
      select: { amount: true, date: true },
    });
    // Every account has one: without it, the account was deleted meanwhile.
    if (!start) return null;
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

  /**
   * The account with its starting balance and its balance at a date, or null
   * if the user has no such account. One snapshot, as `findAll`.
   */
  async findWithBalance(
    id: string,
    date: CalendarDate,
  ): Promise<AccountWithBalance | null> {
    const [account, start, sum] = await this.prisma.$transaction(
      [
        this.prisma.account.findUnique({ where: { id } }),
        this.prisma.transaction.findFirst({
          where: { accountId: id, kind: TransactionKind.STARTING_BALANCE },
          select: { amount: true, date: true },
        }),
        sumUpTo(this.prisma, id, date),
      ],
      ONE_SNAPSHOT,
    );
    if (!account) return null;
    if (!start) throw new Error(`Account ${id} has no starting balance`);
    return {
      account,
      startingBalance: { amount: start.amount, date: fromDbDate(start.date) },
      balance: sumToCents(sum._sum.amount),
    };
  }

  /**
   * Every account of the user, by name ignoring case, with its starting
   * balance and its balance at a date: the sum of its transactions dated up
   * to that date, of every kind (balances.md § Balance at a date). One
   * snapshot, so an account deleted meanwhile is either there with its
   * balance or not there.
   */
  async findAll(date: CalendarDate): Promise<AccountWithBalance[]> {
    const [accounts, starts, sums] = await this.prisma.$transaction(
      [
        this.prisma.account.findMany({ orderBy: { nameKey: 'asc' } }),
        this.prisma.transaction.findMany({
          where: { kind: TransactionKind.STARTING_BALANCE },
          select: { accountId: true, amount: true, date: true },
        }),
        this.prisma.transaction.groupBy({
          by: ['accountId'],
          where: { date: { lte: toDbDate(date) } },
          orderBy: { accountId: 'asc' },
          _sum: { amount: true },
        }),
      ],
      ONE_SNAPSHOT,
    );
    const startOf = new Map(
      starts.map((s) => [
        s.accountId,
        { amount: s.amount, date: fromDbDate(s.date) },
      ]),
    );
    const balanceOf = new Map(
      sums.map((s) => [s.accountId, sumToCents(s._sum?.amount)]),
    );
    return accounts.map((account) => {
      const startingBalance = startOf.get(account.id);
      if (!startingBalance) {
        throw new Error(`Account ${account.id} has no starting balance`);
      }
      // No sum: no transaction up to the date, so the balance is 0.
      const balance = balanceOf.get(account.id) ?? 0;
      return { account, startingBalance, balance };
    });
  }

  /**
   * The balance of an account at `from` and at each later date up to `to` on
   * which it has transactions: a cumulative sum by date, computed by the
   * database (balances.md § Balance at a date, ADR-0003). Raw SQL, for the
   * window function: it filters on the user of the context itself, so another
   * user's account has no rows (D-130), like one that does not exist.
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
        SELECT (
          SELECT COALESCE(SUM("amount"), 0)::bigint
          FROM scoped WHERE "date" <= ${from}::date
        ) AS balance
        FROM "Account"
        WHERE "userId" = ${userId}::uuid AND "id" = ${accountId}::uuid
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
      const sum = await sumUpTo(tx, id, date);
      return sumToCents(sum._sum.amount);
    },
    earliestTransactionBefore: async (date) => {
      const earliest = await tx.transaction.findFirst({
        where: {
          accountId: id,
          kind: { not: TransactionKind.STARTING_BALANCE },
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
          kind: TransactionKind.ADJUSTMENT,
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
    pairWriter: pairWriterOn(tx, userId),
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
        where: {
          accountId: id,
          kind: { not: TransactionKind.STARTING_BALANCE },
        },
        take: 1,
      })) > 0,
    goalNames: () => goalNamesOf(tx, id),
    forcedDeletion: () => forcedDeletionOf(tx, id),
    removeForced: async () => {
      // The foreign key of `transferId` restricts the deletion of either side
      // of a transfer: both links go before the rows (D-80).
      await tx.transaction.updateMany({
        where: counterpartsOf(id),
        data: { kind: TransactionKind.REGULAR, transferId: null },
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

/**
 * The sum of the transactions of an account dated up to a date, of every
 * kind: its balance (balances.md § Balance at a date). Not awaited here, so
 * that it can be one of the queries of a snapshot.
 */
function sumUpTo(client: ScopedReader, id: string, date: CalendarDate) {
  return client.transaction.aggregate({
    where: { accountId: id, date: { lte: toDbDate(date) } },
    _sum: { amount: true },
  });
}

/** The other sides, on other accounts, of the transfers of an account. */
function counterpartsOf(id: string): Prisma.TransactionWhereInput {
  return { accountId: { not: id }, transfer: { is: { accountId: id } } };
}

/**
 * What a forced deletion of the account deletes and converts (D-80,
 * balances.md § API).
 */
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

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
  AccountBusyError,
  AccountMissingError,
  AccountNameTakenError,
} from './accounts.errors.js';

/** The scoped client inside an interactive `$transaction`. */
type ScopedTransaction = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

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
   * Runs `work` in a database transaction that first locks the rows of every
   * account in `ids`, in one query and in order of id (D-139): a write that
   * changes several accounts, such as a transfer, takes them all at once, so
   * two writes that name the same accounts in different orders queue on the
   * first of them instead of deadlocking. `work` gets the accounts in the
   * order of `ids`, a repeated id once per mention. The lock is raw SQL, which
   * the extension does not see: it filters on the user of the context itself,
   * so another user's account is never locked nor waited for, and is missing
   * like one that does not exist (AccountMissingError, when any is missing).
   * A wait for the lock is bounded: past ROW_LOCK_TIMEOUT_MS, or when the
   * transaction cannot start or finish in time, nothing is written and it
   * throws AccountBusyError (src/common/row-lock.ts).
   */
  async withLockedAccounts<T>(
    ids: string[],
    work: (accounts: LockedAccount[]) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('lock');
    // PostgreSQL answers a uuid in lower case, whatever case it was given in.
    const wanted = ids.map((id) => id.toLowerCase());
    const unique = [...new Set(wanted)];
    try {
      return await this.prisma.$transaction(async (tx) => {
        // A wait for the lock past ROW_LOCK_TIMEOUT_MS fails, rather than
        // holding a connection until the holder lets go (D-139).
        await tx.$queryRaw(setLockTimeout());
        // One query, in order of id: two writes that lock the same accounts
        // queue on the first of them and cannot deadlock (D-139).
        const rows = await tx.$queryRaw<
          { id: string; closedAt: Date | null }[]
        >`
        SELECT "id", "closedAt" FROM "Account"
        WHERE "id" = ANY(${unique}::uuid[]) AND "userId" = ${userId}::uuid
        ORDER BY "id"
        FOR UPDATE`;
        if (rows.length !== unique.length) throw new AccountMissingError();
        const closedAt = new Map(rows.map((row) => [row.id, row.closedAt]));
        const starts = await tx.transaction.findMany({
          where: { accountId: { in: unique }, kind: 'STARTING_BALANCE' },
          select: { id: true, accountId: true, amount: true, date: true },
        });
        const startOf = new Map(
          starts.map((start) => [start.accountId, start]),
        );
        const locked = new Map(
          unique.map((id) => {
            const start = startOf.get(id);
            if (!start)
              throw new Error(`Account ${id} has no starting balance`);
            return [
              id,
              lockedAccount(tx, userId, id, closedAt.get(id) ?? null, start),
            ];
          }),
        );
        return work(wanted.map((id) => locked.get(id) as LockedAccount));
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isRowLockBusy(error)) throw new AccountBusyError();
      throw error;
    }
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
  id: string,
  closedAt: Date | null,
  start: { id: string; amount: number; date: Date },
): LockedAccount {
  return {
    id,
    closedAt: closedAt ? fromDbDate(closedAt) : null,
    startingBalance: { amount: start.amount, date: fromDbDate(start.date) },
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

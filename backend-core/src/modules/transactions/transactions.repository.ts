import { Inject, Injectable } from '@nestjs/common';
import { Prisma, Transaction, TransactionKind } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { CalendarDate, toDbDate } from '../../common/calendar-date.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { SearchPosition } from './search-cursor.js';
import {
  AccountLock,
  AccountState,
  ScopedTransaction,
} from '../accounts/account-lock.js';

/** The filters of a search, as the service passes them (D-40). */
export interface TransactionFilters {
  accountIds?: string[];
  kinds?: TransactionKind[];
  dateFrom?: CalendarDate;
  dateTo?: CalendarDate;
  /** `null` among them stands for "no category". */
  categoryIds?: (string | null)[];
  /** `null` among them stands for "no payee". */
  payeeIds?: (string | null)[];
  amountMin?: number;
  amountMax?: number;
  text?: string;
}

/** A transaction to write. */
export interface NewTransaction {
  accountId: string;
  kind: TransactionKind;
  date: CalendarDate;
  amount: number;
  categoryId?: string | null;
  payeeId?: string | null;
  notes?: string | null;
  transferId?: string | null;
}

/**
 * The reads and writes of a write under the account lock, bound to the
 * database transaction that holds it: the service decides, these write
 * (architecture § Backend core modules). Every one goes through the scoped
 * client, which adds the user of the context (D-48).
 */
export interface LockedLedger {
  /** The transaction, read again under the lock; null if the user has none. */
  find(id: string): Promise<Transaction | null>;
  /** Whether the user has a category with the id (a group's id is none, CAT-1). */
  categoryExists(id: string): Promise<boolean>;
  /** Whether the user has a payee with the id. */
  payeeExists(id: string): Promise<boolean>;
  /** The name of a locked account, for a message that names it. */
  accountName(id: string): Promise<string>;
  create(row: NewTransaction): Promise<Transaction>;
  update(id: string, change: TransactionChange): Promise<Transaction>;
  /**
   * Deletes the transactions, the two sides of a transfer together (D-24):
   * their `transferId` first, since each side's foreign key restricts the
   * deletion of the other (D-127).
   */
  remove(ids: string[]): Promise<void>;
}

/** What an edit changes; a field left undefined stays as it is. */
export interface TransactionChange {
  kind?: TransactionKind;
  date?: CalendarDate;
  amount?: number;
  categoryId?: string | null;
  payeeId?: string | null;
  notes?: string | null;
  transferId?: string | null;
}

/**
 * The transactions in the database. The only class of the module that talks
 * to Prisma: it holds no rule and throws no HTTP error. A write runs under the
 * account lock, through AccountLock (D-139): the repository takes it and hands
 * the service the state of the locked accounts and a LockedLedger bound to the
 * transaction, which never leaves this class. Every query goes through the
 * scoped client; the module has no raw SQL of its own (the lock's is in
 * AccountLock, with its isolation test).
 */
@Injectable()
export class TransactionsRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
    private readonly lock: AccountLock,
  ) {}

  /** The user of the request context (D-128). */
  private userId(operation: string): string {
    const userId = this.cls.get('userId');
    if (!userId) throw new MissingUserContextError('Transaction', operation);
    return userId;
  }

  /**
   * Runs `work` under the lock of the accounts in `accountIds`, in order of
   * id (D-139), with the state of the accounts in the order asked. Throws
   * AccountMissingError (with the ids) when an account is not one of the
   * user, AccountBusyError when the lock is not taken in time.
   */
  async withLocked<T>(
    accountIds: string[],
    work: (ledger: LockedLedger, accounts: AccountState[]) => Promise<T>,
  ): Promise<T> {
    const userId = this.userId('lock');
    return this.lock.run(accountIds, (tx, accounts) =>
      work(lockedLedger(tx, userId), accounts),
    );
  }

  /**
   * The accounts a write on the transaction locks: its own, then that of the
   * other side when it is a transfer; null if the user has no such
   * transaction. Read before the lock, so the write reads them again under it.
   */
  async accountsOf(id: string): Promise<string[] | null> {
    const row = await this.prisma.transaction.findUnique({
      where: { id },
      select: { accountId: true, transferId: true },
    });
    if (!row) return null;
    if (!row.transferId) return [row.accountId];
    const other = await this.prisma.transaction.findUnique({
      where: { id: row.transferId },
      select: { accountId: true },
    });
    return other ? [row.accountId, other.accountId] : [row.accountId];
  }

  /**
   * The transactions that match the filters, newest first (date, then when
   * they were written, then id), after `after` when given, at most `take`.
   * The scoped client keeps the search to the user's rows (D-48), the cursor
   * included, since it carries values and no reference.
   */
  async search(
    filters: TransactionFilters,
    after: SearchPosition | null,
    take: number,
  ): Promise<Transaction[]> {
    const where: Prisma.TransactionWhereInput[] = [];
    if (filters.accountIds)
      where.push({ accountId: { in: filters.accountIds } });
    if (filters.kinds) where.push({ kind: { in: filters.kinds } });
    if (filters.dateFrom || filters.dateTo) {
      where.push({
        date: {
          gte: filters.dateFrom ? toDbDate(filters.dateFrom) : undefined,
          lte: filters.dateTo ? toDbDate(filters.dateTo) : undefined,
        },
      });
    }
    if (filters.categoryIds) {
      where.push(oneOf('categoryId', filters.categoryIds));
    }
    if (filters.payeeIds) where.push(oneOf('payeeId', filters.payeeIds));
    if (filters.amountMin !== undefined || filters.amountMax !== undefined) {
      where.push({
        amount: { gte: filters.amountMin, lte: filters.amountMax },
      });
    }
    if (filters.text) {
      // Prisma passes `contains` into a LIKE pattern as it is: escaped here,
      // `%` and `_` are the characters the user typed, not wildcards.
      const contains = {
        contains: filters.text.replace(/[\\%_]/g, '\\$&'),
        mode: 'insensitive' as const,
      };
      where.push({
        OR: [
          { notes: contains },
          { description: contains },
          { importedPayee: contains },
        ],
      });
    }
    if (after) {
      const date = toDbDate(after.date);
      where.push({
        OR: [
          { date: { lt: date } },
          { date, createdAt: { lt: after.createdAt } },
          { date, createdAt: after.createdAt, id: { lt: after.id } },
        ],
      });
    }
    return this.prisma.transaction.findMany({
      where: { AND: where },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  /** The transaction, or null if the user has none with the id. */
  async findById(id: string): Promise<Transaction | null> {
    return this.prisma.transaction.findUnique({ where: { id } });
  }

  /**
   * The account of the other side of each transfer among `rows`, by the id of
   * that side: one query for a whole page (indication 2 of the plan).
   */
  async transferAccounts(rows: Transaction[]): Promise<Map<string, string>> {
    const ids = rows.flatMap((row) => (row.transferId ? [row.transferId] : []));
    if (ids.length === 0) return new Map();
    const sides = await this.prisma.transaction.findMany({
      where: { id: { in: ids } },
      select: { id: true, accountId: true },
    });
    return new Map(sides.map((side) => [side.id, side.accountId]));
  }
}

/**
 * A filter on a reference that may be absent: any of the ids, or none when
 * `null` is among them.
 */
function oneOf(
  field: 'categoryId' | 'payeeId',
  ids: (string | null)[],
): Prisma.TransactionWhereInput {
  const present = ids.filter((id): id is string => id !== null);
  const alternatives: Prisma.TransactionWhereInput[] = [];
  if (present.length > 0) alternatives.push({ [field]: { in: present } });
  if (present.length < ids.length) alternatives.push({ [field]: null });
  return { OR: alternatives };
}

/** The operations of a LockedLedger, on the transaction that holds the lock. */
function lockedLedger(tx: ScopedTransaction, userId: string): LockedLedger {
  return {
    find: (id) => tx.transaction.findUnique({ where: { id } }),
    categoryExists: async (id) =>
      (await tx.category.findUnique({
        where: { id },
        select: { id: true },
      })) !== null,
    payeeExists: async (id) =>
      (await tx.payee.findUnique({ where: { id }, select: { id: true } })) !==
      null,
    accountName: async (id) =>
      (
        await tx.account.findUniqueOrThrow({
          where: { id },
          select: { name: true },
        })
      ).name,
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
    remove: async (ids) => {
      await tx.transaction.updateMany({
        where: { id: { in: ids }, transferId: { not: null } },
        data: { transferId: null },
      });
      await tx.transaction.deleteMany({ where: { id: { in: ids } } });
    },
  };
}

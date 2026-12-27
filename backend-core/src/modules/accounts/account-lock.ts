import { Prisma, TransactionKind } from '@prisma/client';
import { Inject, Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { CalendarDate, fromDbDate } from '../../common/calendar-date.js';
import {
  isRowLockBusy,
  ROW_LOCK_TRANSACTION_OPTIONS,
  setLockTimeout,
} from '../../common/row-lock.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { AccountBusyError, AccountMissingError } from './accounts.errors.js';

/** The scoped client inside an interactive `$transaction`. */
export type ScopedTransaction = Parameters<
  Parameters<PrismaService['$transaction']>[0]
>[0];

/**
 * An account as it stands under its lock: what a write that depends on the
 * account reads before it writes. `isOnBudget` never changes (D-64); the
 * other fields cannot change while the lock is held.
 */
export interface AccountState {
  id: string;
  isOnBudget: boolean;
  closedAt: CalendarDate | null;
  startingBalance: { id: string; amount: number; date: CalendarDate };
}

/**
 * The account lock (D-139), the one way into it for every module that writes
 * transactions on an account: the accounts module itself, the transactions
 * and transfers (#74), the import (#93), closing an account (#134).
 *
 * `run` opens a database transaction that first locks the rows of every
 * account in `ids`, in one query and in order of id, so that two writes that
 * name the same accounts in different orders queue on the first of them
 * instead of deadlocking; then it hands `work` the transaction and the state
 * of the accounts, in the order of `ids` (a repeated id once per mention).
 * Only repositories call it: the transaction never reaches a service.
 *
 * The lock is raw SQL, which the Prisma extension does not scope: it filters
 * on the user of the context itself, so another user's account is never
 * locked nor waited for, and is missing like one that does not exist
 * (AccountMissingError, with the ids that are missing). A wait for the lock is
 * bounded: past ROW_LOCK_TIMEOUT_MS, when the transaction cannot start or
 * finish in time, or when the database breaks a deadlock with another write,
 * nothing is written and it throws AccountBusyError (src/common/row-lock.ts).
 */
@Injectable()
export class AccountLock {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
  ) {}

  async run<T>(
    ids: string[],
    work: (tx: ScopedTransaction, accounts: AccountState[]) => Promise<T>,
  ): Promise<T> {
    const userId = this.cls.get('userId');
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Account, 'lock');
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
          { id: string; isOnBudget: boolean; closedAt: Date | null }[]
        >`
        SELECT "id", "isOnBudget", "closedAt" FROM "Account"
        WHERE "id" = ANY(${unique}::uuid[]) AND "userId" = ${userId}::uuid
        ORDER BY "id"
        FOR UPDATE`;
        if (rows.length !== unique.length) {
          const found = new Set(rows.map((row) => row.id));
          throw new AccountMissingError(unique.filter((id) => !found.has(id)));
        }
        const starts = await tx.transaction.findMany({
          where: {
            accountId: { in: unique },
            kind: TransactionKind.STARTING_BALANCE,
          },
          select: { id: true, accountId: true, amount: true, date: true },
        });
        const startOf = new Map(
          starts.map((start) => [start.accountId, start]),
        );
        const state = new Map(
          rows.map((row): [string, AccountState] => {
            const start = startOf.get(row.id);
            if (!start) {
              throw new Error(`Account ${row.id} has no starting balance`);
            }
            return [
              row.id,
              {
                id: row.id,
                isOnBudget: row.isOnBudget,
                closedAt: row.closedAt ? fromDbDate(row.closedAt) : null,
                startingBalance: {
                  id: start.id,
                  amount: start.amount,
                  date: fromDbDate(start.date),
                },
              },
            ];
          }),
        );
        return work(
          tx,
          wanted.map((id) => state.get(id) as AccountState),
        );
      }, ROW_LOCK_TRANSACTION_OPTIONS);
    } catch (error) {
      if (isRowLockBusy(error)) throw new AccountBusyError();
      throw error;
    }
  }
}

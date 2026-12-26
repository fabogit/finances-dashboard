import { Inject, Injectable } from '@nestjs/common';
import { Prisma, Transaction, TransactionKind } from '@prisma/client';
import { ClsService } from 'nestjs-cls';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MissingUserContextError } from '../../prisma/user-scope.js';
import { RequestContext } from '../../request-context/request-context.js';
import { AccountLock } from '../accounts/account-lock.js';
import { AccountMissingError } from '../accounts/accounts.errors.js';
import { shareCategories } from '../payees/payee-lock.js';
import { SearchPosition } from '../transactions/search-cursor.js';
import {
  NEWEST_FIRST,
  TransactionFilters,
  transactionsWhere,
} from '../transactions/transaction-filters.js';
import { RuleSettableField } from './engine/rule-engine.js';
import { lockTransactions, sharePayees } from './rule-lock.js';
import { PreviewOutdatedError } from './rules.errors.js';

/** The values that the rules give to a transaction; one left out stays. */
export interface TransactionValues {
  payeeId?: string;
  categoryId?: string;
  notes?: string;
}

/** A transaction as it was evaluated, and what to write on it. */
export interface PlannedChange {
  row: Transaction;
  values: TransactionValues;
}

/**
 * The existing transactions that the rules read and change. It checks no
 * request and throws no HTTP error; every model query goes through the scoped
 * client (D-48), and the raw SQL is in rule-lock.ts and payee-lock.ts.
 */
@Injectable()
export class RuleApplicationRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly cls: ClsService<RequestContext>,
    private readonly lock: AccountLock,
  ) {}

  /** The accounts of the user that are on budget: it never changes (D-64). */
  async onBudgetAccounts(): Promise<Set<string>> {
    const rows = await this.prisma.account.findMany({
      where: { isOnBudget: true },
      select: { id: true },
    });
    return new Set(rows.map(({ id }) => id));
  }

  /** The `REGULAR` transactions that match, newest first, after `after`. */
  regular(
    filters: Omit<TransactionFilters, 'kinds'>,
    after: SearchPosition | null,
    take: number,
  ): Promise<Transaction[]> {
    return this.prisma.transaction.findMany({
      where: transactionsWhere(
        { ...filters, kinds: [TransactionKind.REGULAR] },
        after,
      ),
      orderBy: NEWEST_FIRST,
      take,
    });
  }

  /** The transactions with these ids, of any kind; those missing are left out. */
  byIds(ids: string[]): Promise<Transaction[]> {
    return this.prisma.transaction.findMany({ where: { id: { in: ids } } });
  }

  /**
   * Writes the changes, all or none, in one database transaction: it locks the
   * accounts of the transactions, their categories, the categories and the
   * payees it sets, then the transactions (D-159). Throws
   * PreviewOutdatedError, having written nothing, when one of these is gone or
   * a transaction changed since it was read, and AccountBusyError when a wait
   * runs out.
   */
  async write(changes: PlannedChange[]): Promise<void> {
    const userId = this.cls.get('userId');
    if (!userId)
      throw new MissingUserContextError(Prisma.ModelName.Transaction, 'write');
    const accounts = new Set(changes.map(({ row }) => row.accountId));
    // The categories they have now too: the deletion of one changes its
    // transactions in no order of id, and holds it meanwhile (D-159).
    const categories = [
      ...new Set([
        ...valuesOf(changes, RuleSettableField.CATEGORY),
        ...changes.flatMap(({ row }) => row.categoryId ?? []),
      ]),
    ];
    const payees = valuesOf(changes, RuleSettableField.PAYEE);
    try {
      await this.lock.run([...accounts], async (tx) => {
        const foundCategories = await shareCategories(tx, userId, categories);
        const foundPayees = await sharePayees(tx, userId, payees);
        const now = new Map(
          (
            await lockTransactions(
              tx,
              userId,
              changes.map(({ row }) => row.id),
            )
          ).map((row) => [row.id, row.updatedAt.getTime()]),
        );
        const stale = changes.filter(
          ({ row, values }) =>
            now.get(row.id) !== row.updatedAt.getTime() ||
            (values.categoryId && !foundCategories.has(values.categoryId)) ||
            (values.payeeId && !foundPayees.has(values.payeeId)),
        );
        if (stale.length > 0) throw new PreviewOutdatedError(stale.length);
        for (const { ids, values } of sameValues(changes)) {
          await tx.transaction.updateMany({
            where: { id: { in: ids } },
            data: values,
          });
        }
      });
    } catch (error) {
      // An account deleted meanwhile took its transactions with it (D-80).
      if (error instanceof AccountMissingError) {
        const gone = new Set(error.ids);
        throw new PreviewOutdatedError(
          changes.filter(({ row }) => gone.has(row.accountId)).length,
        );
      }
      throw error;
    }
  }
}

/** The distinct ids that the changes set in a field. */
function valuesOf(
  changes: PlannedChange[],
  field: Exclude<RuleSettableField, typeof RuleSettableField.NOTES>,
): string[] {
  const ids = changes.flatMap(({ values }) => values[field] ?? []);
  return [...new Set(ids)];
}

/** The changes by what they write: one update for all that write the same. */
function sameValues(
  changes: PlannedChange[],
): { ids: string[]; values: TransactionValues }[] {
  const groups = new Map<
    string,
    { ids: string[]; values: TransactionValues }
  >();
  for (const { row, values } of changes) {
    const key = JSON.stringify([
      values.payeeId,
      values.categoryId,
      values.notes,
    ]);
    const group = groups.get(key) ?? { ids: [], values };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  return [...groups.values()];
}

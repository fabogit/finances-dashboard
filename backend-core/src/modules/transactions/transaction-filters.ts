import { Prisma, TransactionKind } from '@prisma/client';
import { TransactionField } from './dto/transaction-fields.js';
import { CalendarDate, toDbDate } from '../../common/calendar-date.js';
import { SearchPosition } from './search-cursor.js';

/*
 * The transactions that a set of filters finds, and their order: shared by the
 * search and by the preview of the rules on existing transactions, so that the
 * same filters find the same transactions in both.
 */

/** The filters of a search of transactions, all of which hold (D-40). */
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

/** Newest first: by date, then by when they were written, then by id. */
export const NEWEST_FIRST = [
  { date: 'desc' },
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.TransactionOrderByWithRelationInput[];

/**
 * The condition of the transactions that match the filters and come after
 * `after`, when given, in the order of NEWEST_FIRST. It does not filter on the
 * user: the scoped client does (D-48).
 */
export function transactionsWhere(
  filters: TransactionFilters,
  after: SearchPosition | null,
): Prisma.TransactionWhereInput {
  const where: Prisma.TransactionWhereInput[] = [];
  if (filters.accountIds) where.push({ accountId: { in: filters.accountIds } });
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
    where.push(oneOf(TransactionField.CATEGORY, filters.categoryIds));
  }
  if (filters.payeeIds)
    where.push(oneOf(TransactionField.PAYEE, filters.payeeIds));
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
  return { AND: where };
}

/**
 * A filter on a reference that may be absent: any of the ids, or none when
 * `null` is among them.
 */
function oneOf(
  field: typeof TransactionField.CATEGORY | typeof TransactionField.PAYEE,
  ids: (string | null)[],
): Prisma.TransactionWhereInput {
  const present = ids.filter((id): id is string => id !== null);
  const alternatives: Prisma.TransactionWhereInput[] = [];
  if (present.length > 0) alternatives.push({ [field]: { in: present } });
  if (present.length < ids.length) alternatives.push({ [field]: null });
  return { OR: alternatives };
}

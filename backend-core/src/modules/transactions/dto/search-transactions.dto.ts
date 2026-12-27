import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import { noNulCharacter } from '../../../common/text.schema.js';
import { transactionKindSchema } from './transaction-fields.js';

/**
 * The transactions a page answers when the search names no `limit`: enough
 * to fill a screen of the list. A body schema has no default (ADR-0010), so
 * the service reads it from here.
 */
export const SEARCH_DEFAULT_LIMIT = 50;

/** The most transactions a page answers: bounds the work of one request. */
export const SEARCH_MAX_LIMIT = 200;

/**
 * The most ids a filter takes: more than any account or category list holds.
 * Payees can be more: a search takes at most this many of them, which bounds
 * the query.
 */
export const SEARCH_MAX_IDS = 100;

/**
 * The longest text to look for: a phrase of a description or of the notes
 * holds in it, and it bounds the pattern the database matches on every row.
 */
export const SEARCH_TEXT_MAX_LENGTH = 100;

/** A list of ids, where `null` stands for "none" (uncategorised, no payee). */
const idsOrNone = z.array(idSchema.nullable()).min(1).max(SEARCH_MAX_IDS);

/**
 * The filters that find transactions, whatever their kind: those of the
 * search, and those of the preview of the rules on existing transactions.
 */
export const transactionFilterFields = {
  accountIds: z
    .array(idSchema)
    .min(1)
    .max(SEARCH_MAX_IDS)
    .optional()
    .meta({ description: 'Accounts; a transaction of any of them is found' }),
  dateFrom: calendarDateSchema
    .optional()
    .meta({ description: 'The first date, included, YYYY-MM-DD' }),
  dateTo: calendarDateSchema
    .optional()
    .meta({ description: 'The last date, included, YYYY-MM-DD' }),
  categoryIds: idsOrNone.optional().meta({
    description:
      'Categories; null stands for the uncategorised transactions (D-28, CAT-3)',
  }),
  payeeIds: idsOrNone.optional().meta({
    description: 'Payees; null stands for the transactions with no payee',
  }),
  amountMin: centsSchema.optional().meta({
    description:
      'The lowest amount, included, in cents, signed: −5000 is −50.00 €',
  }),
  amountMax: centsSchema
    .optional()
    .meta({ description: 'The highest amount, included, in cents, signed' }),
  text: z
    .string()
    .trim()
    .min(1)
    .max(SEARCH_TEXT_MAX_LENGTH)
    .check(noNulCharacter)
    .optional()
    .meta({
      description:
        'Found in the notes, the bank description or the bank payee text, ignoring case',
    }),
};

/** The cursor of a list of transactions, as a request sends it back. */
export const cursorSchema = z
  .string()
  .min(1)
  .max(500)
  .check(noNulCharacter)
  .meta({
    description: 'The nextCursor of the previous page, with the same filters',
  });

/** Refuses filters whose two ends are the wrong way round. */
export function endsInOrder(
  filters: {
    dateFrom?: string;
    dateTo?: string;
    amountMin?: number;
    amountMax?: number;
  },
  context: z.RefinementCtx,
): void {
  const { dateFrom, dateTo, amountMin, amountMax } = filters;
  if (dateFrom && dateTo && dateFrom > dateTo) {
    context.addIssue({
      code: 'custom',
      path: ['dateTo' satisfies keyof typeof filters],
      message: 'must not be before dateFrom',
    });
  }
  if (
    amountMin !== undefined &&
    amountMax !== undefined &&
    amountMin > amountMax
  ) {
    context.addIssue({
      code: 'custom',
      path: ['amountMax' satisfies keyof typeof filters],
      message: 'must not be below amountMin',
    });
  }
}

/**
 * The search of transactions (D-40): every filter is optional, the filters
 * hold together, and the values of a list are alternatives. A filter with an
 * id of another user finds nothing: it is a filter, not a reference.
 */
export const searchTransactionsSchema = z
  .object({
    ...transactionFilterFields,
    kinds: z
      .array(transactionKindSchema)
      .min(1)
      .max(transactionKindSchema.options.length)
      .optional()
      .meta({ description: 'Kinds; a transaction of any of them is found' }),
    limit: z.int().min(1).max(SEARCH_MAX_LIMIT).optional().meta({
      description: 'The most transactions a page has',
      default: SEARCH_DEFAULT_LIMIT,
    }),
    cursor: cursorSchema.optional(),
  })
  .superRefine(endsInOrder)
  .meta({ id: 'SearchTransactions' });

export type SearchTransactionsDto = z.infer<typeof searchTransactionsSchema>;

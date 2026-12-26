import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';

const range = {
  from: calendarDateSchema.optional().meta({
    description:
      'The first date, included, YYYY-MM-DD; left out: the date of the starting balance, or `to` when that comes first',
  }),
  to: calendarDateSchema.optional().meta({
    description:
      "The last date, included, YYYY-MM-DD; left out: today in the user's time zone (D-30)",
  }),
};

/**
 * The range of a balance history, both ends included. `from` defaults to the
 * date of the starting balance, or to `to` when that comes first, and `to` to
 * today in the user's time zone (D-30); a `to` after today shows future-dated
 * transactions on their dates (D-66).
 * No `.meta({ id })`, as for every query schema (see balance-query.dto.ts).
 */
export const balanceHistoryQuerySchema = z
  .object(range)
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['to' satisfies keyof typeof range],
    message: 'must not be before from',
  });

export type BalanceHistoryQueryDto = z.infer<typeof balanceHistoryQuerySchema>;

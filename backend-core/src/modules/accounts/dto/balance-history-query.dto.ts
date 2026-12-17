import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';

/**
 * The range of a balance history, both ends included. `from` defaults to the
 * date of the starting balance, `to` to today in the user's time zone (D-30);
 * a `to` after today shows future-dated transactions on their dates (D-66).
 * No `.meta({ id })`, as for every query schema (see balance-query.dto.ts).
 */
export const balanceHistoryQuerySchema = z
  .object({
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, {
    path: ['to'],
    message: 'must not be before from',
  });

export type BalanceHistoryQueryDto = z.infer<typeof balanceHistoryQuerySchema>;

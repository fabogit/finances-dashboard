import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';

/** The date of a balance; without one, today in the user's time zone (D-30). */
export const balanceQuerySchema = z
  .object({
    date: calendarDateSchema.optional(),
  })
  .meta({ id: 'BalanceQuery' });

export type BalanceQueryDto = z.infer<typeof balanceQuerySchema>;

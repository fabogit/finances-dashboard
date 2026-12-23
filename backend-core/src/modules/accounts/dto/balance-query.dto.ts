import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';

/**
 * The date of a balance; without one, today in the user's time zone (D-30).
 * A query schema has no `.meta({ id })`: Swagger documents a named schema as
 * a reference, and cannot expand a reference into query parameters.
 */
export const balanceQuerySchema = z.object({
  date: calendarDateSchema.optional().meta({
    description:
      "The date of the balance, YYYY-MM-DD; left out: today in the user's time zone (D-30)",
  }),
});

export type BalanceQueryDto = z.infer<typeof balanceQuerySchema>;

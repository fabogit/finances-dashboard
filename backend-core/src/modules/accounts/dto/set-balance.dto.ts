import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { balanceSchema } from '../../../common/money.schema.js';

/**
 * Setting the balance of an account at a date: reconciling it with the bank
 * or changing the value of an investment (D-67). Without a date, today in the
 * user's time zone (D-30).
 */
export const setBalanceSchema = z
  .object({
    balance: balanceSchema.meta({
      description:
        'The balance the account should have at the date, in cents: the bank statement, or the value of the investment',
    }),
    date: calendarDateSchema.optional().meta({
      description:
        "The date of the balance, YYYY-MM-DD; left out: today in the user's time zone (D-30). Not before the starting balance (D-65)",
    }),
  })
  .meta({ id: 'SetBalance' });

export type SetBalanceDto = z.infer<typeof setBalanceSchema>;

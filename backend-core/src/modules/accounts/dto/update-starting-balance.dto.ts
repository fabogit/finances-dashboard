import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';

/**
 * Changing the amount or the date of an account's starting balance (D-65).
 * Neither can be cleared: an account always has one.
 */
export const updateStartingBalanceSchema = z
  .object({
    amount: centsSchema.optional(),
    date: calendarDateSchema.optional().meta({
      description:
        'Refused after the date of a transaction of the account: none may be dated before the starting balance (D-65).',
    }),
  })
  .meta({ id: 'UpdateStartingBalance' });

export type UpdateStartingBalanceDto = z.infer<
  typeof updateStartingBalanceSchema
>;

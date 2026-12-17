import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import {
  accountNameSchema,
  accountTypeSchema,
  institutionSchema,
} from './account-fields.js';

/** The balance an account opens with, and the date it applies to (D-65). */
export const startingBalanceSchema = z
  .object({
    amount: centsSchema,
    date: calendarDateSchema,
  })
  .meta({ id: 'StartingBalance' });

/**
 * Opening an account (balances.md § Opening an account). `isOnBudget` is
 * chosen here and never changes (D-64); the currency is not asked, since EUR
 * is the only one in the MVP (D-07).
 */
export const createAccountSchema = z
  .object({
    name: accountNameSchema,
    type: accountTypeSchema,
    isOnBudget: z.boolean().meta({
      description:
        'Whether its transactions count as income and spending. Fixed at creation (D-64).',
    }),
    institution: institutionSchema.optional(),
    startingBalance: startingBalanceSchema,
  })
  .meta({ id: 'CreateAccount' });

export type CreateAccountDto = z.infer<typeof createAccountSchema>;

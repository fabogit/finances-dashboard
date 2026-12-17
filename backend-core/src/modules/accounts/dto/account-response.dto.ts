import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { balanceSchema } from '../../../common/money.schema.js';
import { accountTypeSchema } from './account-fields.js';
import { startingBalanceSchema } from './create-account.dto.js';

/** An account, with its starting balance and its current balance (D-66). */
export const accountResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    type: accountTypeSchema,
    isOnBudget: z.boolean(),
    currency: z.string().meta({ example: 'EUR' }),
    institution: z.string().nullable(),
    defaultImportTemplateId: z.uuid().nullable(),
    closedAt: calendarDateSchema.nullable(),
    startingBalance: startingBalanceSchema,
    balance: balanceSchema.meta({
      description:
        "The current balance: the sum of the transactions dated up to today in the user's time zone (D-30, D-66).",
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Account' });

export type AccountResponse = z.infer<typeof accountResponseSchema>;

/** The balance of an account at a date (balances.md § Balance at a date). */
export const balanceResponseSchema = z
  .object({
    accountId: z.uuid(),
    date: calendarDateSchema,
    balance: balanceSchema,
  })
  .meta({ id: 'AccountBalance' });

export type BalanceResponse = z.infer<typeof balanceResponseSchema>;

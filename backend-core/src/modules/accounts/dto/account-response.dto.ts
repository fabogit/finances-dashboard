import { TransactionKind } from '@prisma/client';
import { z } from 'zod';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { balanceSchema, centsSchema } from '../../../common/money.schema.js';
import { transferPairSchema } from '../../transactions/transfer-pair.js';
import { accountTypeSchema } from './account-fields.js';
import { startingBalanceSchema } from './create-account.dto.js';

/** An account, with its starting balance and its current balance (D-66). */
export const accountResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    type: accountTypeSchema,
    isOnBudget: z.boolean().meta({
      description:
        'Whether its transactions count as income and spending; fixed when the account is opened (D-64)',
    }),
    currency: z.string().meta({
      description: 'The ISO 4217 code; always EUR for now (D-07)',
      example: 'EUR',
    }),
    institution: z.string().nullable().meta({
      description: 'The bank or broker, for display; null when not given',
    }),
    defaultImportTemplateId: z.uuid().nullable().meta({
      description:
        'The import template used when an upload names none (D-43); null when there is none',
    }),
    closedAt: calendarDateSchema.nullable().meta({
      description:
        'The day the account was closed, YYYY-MM-DD; null while it is open',
    }),
    startingBalance: startingBalanceSchema,
    balance: balanceSchema.meta({
      description:
        "The current balance, in cents: the sum of the transactions dated up to today in the user's time zone (D-30, D-66).",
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

/** The difference between the balance asked for and the derived one; nothing written. */
export const balancePreviewSchema = z
  .object({
    accountId: z.uuid(),
    date: calendarDateSchema,
    derivedBalance: balanceSchema.meta({
      description:
        'The balance derived from the transactions at the date, in cents',
    }),
    balance: balanceSchema.meta({
      description: 'The balance asked for, in cents',
    }),
    difference: balanceSchema.meta({
      description:
        'balance − derivedBalance, in cents: the amount of the adjustment a confirmation writes',
    }),
  })
  .meta({ id: 'BalancePreview' });

export type BalancePreview = z.infer<typeof balancePreviewSchema>;

/** The adjustment a confirmation wrote. */
export const adjustmentSchema = z
  .object({
    id: z.uuid(),
    kind: z
      .literal(TransactionKind.ADJUSTMENT)
      .meta({ description: 'The kind of the transaction written' }),
    amount: centsSchema,
    date: calendarDateSchema,
  })
  .meta({ id: 'Adjustment' });

/**
 * The confirmation: the difference computed when it ran, and the adjustment
 * it wrote, or `null` when there was no difference and nothing was written
 * (BAL-4).
 */
export const balanceAdjustmentResultSchema = balancePreviewSchema
  .extend({
    adjustment: adjustmentSchema.nullable().meta({
      description:
        'The adjustment written; null when there was no difference, so nothing was written (BAL-4)',
    }),
  })
  .meta({ id: 'BalanceAdjustmentResult' });

export type BalanceAdjustmentResult = z.infer<
  typeof balanceAdjustmentResultSchema
>;

/**
 * The balance of an account over a range: the balance at `from`, then one
 * point for each later date on which the account has transactions. The
 * balance at any date of the range is the last point on or before it.
 */
export const balanceHistorySchema = z
  .object({
    accountId: z.uuid(),
    from: calendarDateSchema,
    to: calendarDateSchema,
    points: z
      .array(z.object({ date: calendarDateSchema, balance: balanceSchema }))
      .meta({
        description:
          'The balance at `from`, then at each later date with a transaction; between two points it does not change',
      }),
  })
  .meta({ id: 'BalanceHistory' });

export type BalanceHistory = z.infer<typeof balanceHistorySchema>;

/** A closed account, and the transfer that moved its balance (D-63). */
export const accountClosureSchema = z
  .object({
    account: accountResponseSchema,
    closingTransfer: transferPairSchema.nullable().meta({
      description:
        'The transfer dated today that moved the balance, with the notes "Closing account"; null when the balance was 0',
    }),
  })
  .meta({ id: 'AccountClosure' });

export type AccountClosure = z.infer<typeof accountClosureSchema>;

/**
 * What a forced deletion deletes and converts (D-80, balances.md § API): the
 * preview answers what it would do, the confirmation what it did.
 */
export const forcedDeletionSchema = z
  .object({
    transactions: z.int().nonnegative().meta({
      description:
        'The transactions of the account deleted with it, its starting balance included',
    }),
    counterparts: z.int().nonnegative().meta({
      description:
        'The other sides of its transfers, on other accounts, that become REGULAR transactions with no transfer: their amount, date and category stay, so no balance moves',
    }),
    counterpartAccountIds: z.array(z.uuid()).meta({
      description:
        'The accounts of those other sides, each once, in order of id',
    }),
  })
  .meta({ id: 'ForcedDeletion' });

export type ForcedDeletion = z.infer<typeof forcedDeletionSchema>;

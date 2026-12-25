import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import { notesSchema } from './transaction-fields.js';

/**
 * Creating a transaction: always a `REGULAR` one (D-25). `kind` is named and
 * refused, so a client that asks for another kind learns where it is made
 * instead of getting a `REGULAR` transaction: a transfer through
 * `POST /transfers`, an adjustment and the starting balance through the
 * account (D-65, D-67). The time, the bank's description and payee text come
 * only from the import (#93).
 */
export const createTransactionSchema = z
  .object({
    accountId: idSchema,
    date: calendarDateSchema,
    amount: centsSchema,
    categoryId: idSchema.optional().meta({
      description:
        'A category, never a group (D-27); only on an on-budget account (D-96). Left out: the one the rules of the user give, or uncategorised (D-28, D-94).',
    }),
    payeeId: idSchema.optional().meta({
      description:
        'The payee. Left out: the one the rules of the user give, or none (D-94).',
    }),
    notes: notesSchema.optional().meta({
      description:
        'Free text. Left out: the notes the rules of the user give, or none (D-94).',
    }),
    kind: z
      .never({
        error:
          'a transaction is created REGULAR; transfers through POST /transfers, adjustments and starting balances through the account',
      })
      .optional()
      .meta({
        description:
          'Refused: a transaction is created REGULAR (D-25); transfers through POST /transfers.',
      }),
  })
  .meta({ id: 'CreateTransaction' });

export type CreateTransactionDto = z.infer<typeof createTransactionSchema>;

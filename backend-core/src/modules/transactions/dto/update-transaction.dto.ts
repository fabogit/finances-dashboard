import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import { notesSchema } from './transaction-fields.js';

/**
 * Editing a transaction; `null` clears the category, the payee or the notes.
 * On a side of a transfer the amount and the notes change on both sides, the
 * date and the category on this one only (D-73). `kind` takes only
 * `REGULAR`: it converts an `ADJUSTMENT` (D-69). `accountId` is named and
 * refused: a transaction stays on its account (K-Q9). Unknown fields, such as
 * `transferId`, are dropped (ADR-0010).
 */
export const updateTransactionSchema = z
  .object({
    date: calendarDateSchema.optional(),
    amount: centsSchema.optional(),
    categoryId: idSchema.nullable().optional(),
    payeeId: idSchema.nullable().optional(),
    notes: notesSchema.nullable().optional(),
    kind: z.literal('REGULAR').optional().meta({
      description:
        'Converts an ADJUSTMENT into a REGULAR transaction (D-69); a REGULAR one stays as it is.',
    }),
    accountId: z
      .never({
        error:
          'cannot be changed; delete the transaction and create it on the other account',
      })
      .optional()
      .meta({
        description: 'Refused: a transaction stays on its account.',
      }),
  })
  .meta({ id: 'UpdateTransaction' });

export type UpdateTransactionDto = z.infer<typeof updateTransactionSchema>;

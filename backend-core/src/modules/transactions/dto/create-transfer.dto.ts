import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { MAX_CENTS } from '../../../common/money.schema.js';
import { notesSchema } from './transaction-fields.js';

/**
 * Recording a transfer by hand (D-24): `amount` is what moves, positive; the
 * source side gets it negative, the destination positive, both on `date`.
 * The category goes on the on-budget side of a transfer that crosses the
 * on/off-budget boundary (D-71), and nowhere else.
 */
export const createTransferSchema = z
  .object({
    fromAccountId: idSchema,
    toAccountId: idSchema,
    amount: z.int().min(1).max(MAX_CENTS).meta({
      description: 'Cents moved, greater than 0: 50000 is 500.00 €',
    }),
    date: calendarDateSchema,
    categoryId: idSchema.optional().meta({
      description:
        'Only for a transfer between an on-budget and an off-budget account: it goes on the on-budget side (D-71)',
    }),
    notes: notesSchema.optional(),
  })
  .meta({ id: 'CreateTransfer' });

export type CreateTransferDto = z.infer<typeof createTransferSchema>;

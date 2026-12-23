import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';

/**
 * Turning a REGULAR transaction into the first side of a transfer
 * (transfers.md § Creating a transfer): the counterpart is generated on
 * `accountId` with the opposite amount, the same date and the same notes.
 * `categoryId` is allowed only for a transfer that crosses the on/off-budget
 * boundary, and goes on its on-budget side (D-71).
 */
export const transferFromTransactionSchema = z
  .object({
    transactionId: idSchema,
    accountId: idSchema.meta({
      description:
        'The account of the counterpart, other than the transaction’s',
    }),
    categoryId: idSchema.optional().meta({
      description:
        'Only for a transfer between an on-budget and an off-budget account: it goes on the on-budget side (D-71); without it, the transaction keeps its category only if it is that side',
    }),
  })
  .meta({ id: 'TransferFromTransaction' });

export type TransferFromTransactionDto = z.infer<
  typeof transferFromTransactionSchema
>;

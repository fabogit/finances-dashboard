import { z } from 'zod';

/**
 * Linking two existing transactions as the sides of a transfer (R8, TRF-10):
 * two REGULAR transactions on different accounts, with opposite amounts.
 */
export const linkTransferSchema = z
  .object({
    transactionIds: z.array(z.uuid()).length(2).meta({
      description:
        'The two transactions, in any order: REGULAR, on two different accounts, with opposite amounts other than 0',
    }),
  })
  .meta({ id: 'LinkTransfer' });

export type LinkTransferDto = z.infer<typeof linkTransferSchema>;

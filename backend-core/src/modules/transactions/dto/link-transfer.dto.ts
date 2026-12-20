import { z } from 'zod';

/**
 * Linking two existing transactions as the sides of a transfer (R8, TRF-10):
 * two REGULAR transactions on different accounts, with opposite amounts.
 */
export const linkTransferSchema = z
  .object({
    transactionIds: z
      .array(z.uuid())
      .length(2)
      // Zod runs a refinement even after .length fails: count the distinct ids.
      .refine(
        (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
        {
          error: 'two different transactions',
        },
      )
      .meta({
        description:
          'Two different transactions, in any order: REGULAR, on two different accounts, with opposite amounts other than 0',
      }),
  })
  .meta({ id: 'LinkTransfer' });

export type LinkTransferDto = z.infer<typeof linkTransferSchema>;

import { z } from 'zod';

/** A payee: the clean name of who was paid, or who paid (D-12). */
export const payeeResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string().meta({ example: 'Esselunga' }),
    defaultCategoryId: z.uuid().nullable().meta({
      description:
        'The category proposed for its transactions when no rule sets one (D-13)',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Payee' });

export type PayeeResponse = z.infer<typeof payeeResponseSchema>;

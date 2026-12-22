import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';

/**
 * The target of a deletion, for its preview and its confirmation
 * (categories.md § Deleting a category): the category that receives what
 * pointed to the deleted one, or `null` for none. Required, so that a client
 * that forgets it gets a 400 instead of uncategorising every transaction.
 */
export const deletionRequestSchema = z
  .object({
    targetCategoryId: idSchema.nullable().meta({
      description:
        'The category that receives the transactions, payee defaults, rule actions and template mappings; null for none: transactions and payee defaults become uncategorised, rule actions and template mappings are removed (D-29, D-76, D-95)',
    }),
  })
  .meta({ id: 'CategoryDeletionRequest' });

export type DeletionRequestDto = z.infer<typeof deletionRequestSchema>;

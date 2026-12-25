import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { payeeNameSchema } from './payee-fields.js';

/**
 * Renaming a payee or changing its default category. Its transactions and
 * rules reference the payee, so a new name shows on all of them.
 */
export const updatePayeeSchema = z
  .object({
    name: payeeNameSchema.optional().meta({ example: 'Esselunga' }),
    defaultCategoryId: idSchema.nullable().optional().meta({
      description:
        'The category proposed for its transactions when no rule sets one; null clears it (D-13)',
    }),
  })
  .meta({ id: 'UpdatePayee' });

export type UpdatePayeeDto = z.infer<typeof updatePayeeSchema>;

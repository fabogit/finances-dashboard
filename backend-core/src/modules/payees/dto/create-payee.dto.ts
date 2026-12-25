import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { payeeNameSchema } from './payee-fields.js';

/** Creating a payee (rules-payees.md § Payees). */
export const createPayeeSchema = z
  .object({
    name: payeeNameSchema.meta({ example: 'Esselunga' }),
    defaultCategoryId: idSchema.optional().meta({
      description:
        'The category proposed for its transactions when no rule sets one (D-13). Left out: none',
    }),
  })
  .meta({ id: 'CreatePayee' });

export type CreatePayeeDto = z.infer<typeof createPayeeSchema>;

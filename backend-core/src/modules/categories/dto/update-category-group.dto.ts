import { z } from 'zod';
import { categoryNameSchema } from './category-fields.js';

/**
 * Renaming a group. Unknown fields are dropped, as everywhere (ADR-0010),
 * except `isIncome`: it is named and refused, so a client that tries to move
 * a group across the income/spending line learns that it cannot, instead of
 * seeing the request accepted. Its past income would become spending (D-74).
 */
export const updateCategoryGroupSchema = z
  .object({
    name: categoryNameSchema.optional().meta({ example: 'House' }),
    isIncome: z
      .never({ error: 'cannot be changed after the group is created (D-74)' })
      .optional()
      .meta({
        description:
          'Refused: the side of a group is fixed at creation; create another group and move the categories on the same side (D-74).',
      }),
  })
  .meta({ id: 'UpdateCategoryGroup' });

export type UpdateCategoryGroupDto = z.infer<typeof updateCategoryGroupSchema>;

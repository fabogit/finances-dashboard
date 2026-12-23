import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { categoryNameSchema, expenseTypeSchema } from './category-fields.js';

/**
 * Renaming a category, moving it to another group or changing its 50/30/20
 * classification, in one request or several
 * (categories.md § Groups and categories). A move keeps its transactions,
 * budget amounts, payee defaults and rules, and stays on its side of the
 * income/spending line (D-74). A bootstrap category keeps its `systemKey`
 * (D-28, CAT-8).
 */
export const updateCategorySchema = z
  .object({
    name: categoryNameSchema.optional().meta({ example: 'Mortgage' }),
    groupId: idSchema.optional().meta({
      description:
        'The group to move it to, on the same side of the income/spending line (D-74)',
    }),
    expenseType: expenseTypeSchema.nullable().optional().meta({
      description:
        'The 50/30/20 classification, only in a spending group; null clears it (D-142)',
    }),
  })
  .meta({ id: 'UpdateCategory' });

export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;

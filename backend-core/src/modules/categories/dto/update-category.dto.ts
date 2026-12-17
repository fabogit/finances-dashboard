import { z } from 'zod';
import { categoryNameSchema, idSchema } from './category-fields.js';

/**
 * Renaming a category or moving it to another group, in one request or two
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
  })
  .meta({ id: 'UpdateCategory' });

export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;

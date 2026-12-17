import { z } from 'zod';
import { categoryNameSchema } from './category-fields.js';

/**
 * Renaming a category (categories.md § Groups and categories). A bootstrap
 * category keeps its `systemKey` (D-28, CAT-8).
 */
export const updateCategorySchema = z
  .object({
    name: categoryNameSchema.optional().meta({ example: 'Mortgage' }),
  })
  .meta({ id: 'UpdateCategory' });

export type UpdateCategoryDto = z.infer<typeof updateCategorySchema>;

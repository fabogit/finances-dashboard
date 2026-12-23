import { z } from 'zod';
import { categoryNameSchema } from './category-fields.js';

/**
 * Creating a category group (categories.md § Groups and categories). Its side
 * of the income/spending line is chosen here and never changes (D-142).
 */
export const createCategoryGroupSchema = z
  .object({
    name: categoryNameSchema.meta({ example: 'Home' }),
    isIncome: z.boolean().meta({
      description:
        'Whether its categories are income, for the budget and the analytics. Fixed at creation (D-142).',
    }),
  })
  .meta({ id: 'CreateCategoryGroup' });

export type CreateCategoryGroupDto = z.infer<typeof createCategoryGroupSchema>;

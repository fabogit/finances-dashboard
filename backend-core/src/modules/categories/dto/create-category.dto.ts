import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { categoryNameSchema, expenseTypeSchema } from './category-fields.js';

/**
 * Creating a category inside a group (categories.md § Groups and categories).
 * A category belongs to a group and contains nothing (D-27); `groupId` must be
 * a group of the user, never a category (CAT-2). `systemKey` is not asked:
 * only the bootstrap sets it (D-28).
 */
export const createCategorySchema = z
  .object({
    groupId: idSchema.meta({ description: 'The group it belongs to' }),
    name: categoryNameSchema.meta({ example: 'Utilities' }),
    expenseType: expenseTypeSchema.optional().meta({
      description:
        'The 50/30/20 classification; only in a spending group (D-142). Left out: not classified',
    }),
  })
  .meta({ id: 'CreateCategory' });

export type CreateCategoryDto = z.infer<typeof createCategorySchema>;

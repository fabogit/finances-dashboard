import { z } from 'zod';
import { expenseTypeSchema } from './category-fields.js';

/** A category: where a transaction or a budget amount is classified (D-27). */
export const categoryResponseSchema = z
  .object({
    id: z.uuid(),
    groupId: z.uuid(),
    name: z.string().meta({ example: 'Utilities' }),
    expenseType: expenseTypeSchema.nullable().meta({
      description:
        'The 50/30/20 classification; null when not classified (D-62)',
    }),
    systemKey: z.string().nullable().meta({
      description:
        'Stable key of a category created by the bootstrap, kept when it is renamed; it protects nothing (D-28)',
      example: 'UTILITIES',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Category' });

export type CategoryResponse = z.infer<typeof categoryResponseSchema>;

/** A category group with its categories, by name ignoring case. */
export const categoryGroupResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string().meta({ example: 'Home' }),
    isIncome: z.boolean(),
    categories: z.array(categoryResponseSchema),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'CategoryGroup' });

export type CategoryGroupResponse = z.infer<typeof categoryGroupResponseSchema>;

import { z } from 'zod';
import { WarningCode } from '../../../common/warning-codes.js';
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
    isIncome: z.boolean().meta({
      description:
        'Whether its categories are income; fixed when the group is created (D-142)',
    }),
    categories: z.array(categoryResponseSchema),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'CategoryGroup' });

export type CategoryGroupResponse = z.infer<typeof categoryGroupResponseSchema>;

/**
 * What points to a category, as a deletion moves or removes it (D-29, D-95):
 * the same five counts in the preview and in the confirmation.
 */
export const deletionCountsSchema = z
  .object({
    transactions: z.int().min(0).meta({
      description:
        'Moved to the target, or uncategorised with no target (D-29)',
    }),
    monthlyBudgets: z.int().min(0).meta({
      description: 'Deleted, never moved to the target (D-29)',
    }),
    payees: z.int().min(0).meta({
      description: 'Payees whose default category it is',
    }),
    ruleActions: z.int().min(0).meta({
      description: '"Set category" rule actions, one per rule (D-76)',
    }),
    templateMappings: z.int().min(0).meta({
      description: 'Import template mappings of a bank category to it (D-95)',
    }),
  })
  .meta({ id: 'CategoryDeletionCounts' });

/**
 * What a deletion drops rather than moves, for the client to warn about
 * before the user confirms (CAT-4): the monthly budgets, always deleted
 * (D-29), and, with no target, the rule actions (D-76) and the template
 * mappings (D-95). A warning is listed only when its count is above zero.
 */
export const DELETION_WARNINGS = [
  WarningCode.MONTHLY_BUDGETS_DELETED,
  WarningCode.RULE_ACTIONS_REMOVED,
  WarningCode.TEMPLATE_MAPPINGS_REMOVED,
] as const;

export type DeletionWarning = (typeof DELETION_WARNINGS)[number];

/** The preview of a category deletion: nothing is written (CAT-4). */
export const categoryDeletionPreviewSchema = z
  .object({
    categoryId: z.uuid(),
    targetCategoryId: z.uuid().nullable().meta({
      description:
        'The category that receives what pointed to the deleted one; null for none',
    }),
    counts: deletionCountsSchema,
    warnings: z.array(z.enum(DELETION_WARNINGS)).meta({
      description:
        'What the deletion removes rather than moves; empty when it removes nothing (CAT-4)',
    }),
  })
  .meta({ id: 'CategoryDeletionPreview' });

export type CategoryDeletionPreview = z.infer<
  typeof categoryDeletionPreviewSchema
>;

/**
 * The confirmation of a category deletion: the counts of what it moved or
 * removed when it ran, which may differ from the preview if something changed
 * in between (D-29).
 */
export const categoryDeletionResultSchema = categoryDeletionPreviewSchema.meta({
  id: 'CategoryDeletionResult',
});

export type CategoryDeletionResult = z.infer<
  typeof categoryDeletionResultSchema
>;

/**
 * The preview of a group deletion: one deletion of all its categories, with
 * one target, and the counts of each and their sum (D-77, CAT-11). An empty
 * group has no categories and is deleted directly.
 */
export const groupDeletionPreviewSchema = z
  .object({
    groupId: z.uuid(),
    targetCategoryId: z.uuid().nullable().meta({
      description:
        'The category that receives what pointed to the deleted one; null for none',
    }),
    categories: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        counts: deletionCountsSchema,
      }),
    ),
    counts: deletionCountsSchema.meta({
      description: 'The sum of the counts of its categories',
    }),
    warnings: z.array(z.enum(DELETION_WARNINGS)).meta({
      description:
        'What the deletion removes rather than moves; empty when it removes nothing (CAT-4)',
    }),
  })
  .meta({ id: 'CategoryGroupDeletionPreview' });

export type GroupDeletionPreview = z.infer<typeof groupDeletionPreviewSchema>;

/**
 * The confirmation of a group deletion: the counts of each category as read
 * under the lock, and the total of what the writes moved or removed. The total
 * can be lower than their sum, never higher: a write that points to a locked
 * category waits, but one that takes a row away from it does not.
 */
export const groupDeletionResultSchema = groupDeletionPreviewSchema
  .extend({
    counts: deletionCountsSchema.meta({
      description:
        'What the deletion moved or removed; lower than the sum of its categories when another write took a row away from one of them meanwhile',
    }),
  })
  .meta({ id: 'CategoryGroupDeletionResult' });

export type GroupDeletionResult = z.infer<typeof groupDeletionResultSchema>;

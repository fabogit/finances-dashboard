import { z } from 'zod';
import { WarningCode } from '../../../common/warning-codes.js';

/** A payee: the clean name of who was paid, or who paid (D-12). */
export const payeeResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string().meta({ example: 'Esselunga' }),
    defaultCategoryId: z.uuid().nullable().meta({
      description:
        'The category proposed for its transactions when no rule sets one (D-13)',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Payee' });

export type PayeeResponse = z.infer<typeof payeeResponseSchema>;

/** What points to a payee, and a merge or a deletion changes (D-91). */
export const payeeChangeCountsSchema = z
  .object({
    transactions: z.int().min(0).meta({
      description: 'Its transactions, on open and closed accounts',
    }),
    rules: z.int().min(0).meta({
      description: 'The rules that test it, set it, or both, each once',
    }),
    ruleConditions: z.int().min(0).meta({
      description: 'The rule conditions that test it',
    }),
    ruleActions: z.int().min(0).meta({
      description: 'The rule actions that set it, one per rule at most',
    }),
  })
  .meta({ id: 'PayeeChangeCounts' });

/** The preview of a merge: nothing is written (RUL-11). */
export const payeeMergePreviewSchema = z
  .object({
    payeeId: z.uuid().meta({ description: 'The payee that is merged' }),
    targetPayeeId: z.uuid(),
    counts: payeeChangeCountsSchema.meta({
      description: 'What moves to the target',
    }),
    defaultCategoryId: z.uuid().nullable().meta({
      description:
        'The default category of the target after the merge: its own, or the one of the merged payee when it has none',
    }),
  })
  .meta({ id: 'PayeeMergePreview' });

export type PayeeMergePreview = z.infer<typeof payeeMergePreviewSchema>;

/**
 * The confirmation of a merge: what it moved when it ran, which differs from
 * the preview if something changed in between.
 */
export const payeeMergeResultSchema = payeeMergePreviewSchema.meta({
  id: 'PayeeMergeResult',
});

export type PayeeMergeResult = z.infer<typeof payeeMergeResultSchema>;

/**
 * What the client warns about before the user confirms a deletion (D-91),
 * each only when it happens. MERGE_SUGGESTED, when something points to the
 * payee, is only in the preview: after the deletion there is nothing to merge.
 */
export const PAYEE_DELETION_WARNINGS = [
  WarningCode.RULE_ACTIONS_REMOVED,
  WarningCode.RULES_LEFT_WITHOUT_ACTIONS,
  WarningCode.CONDITIONS_ON_DELETED_PAYEE,
  WarningCode.MERGE_SUGGESTED,
] as const;

export type PayeeDeletionWarning = (typeof PAYEE_DELETION_WARNINGS)[number];

/** The preview of a deletion: nothing is written (RUL-12). */
export const payeeDeletionPreviewSchema = z
  .object({
    payeeId: z.uuid(),
    counts: payeeChangeCountsSchema.meta({
      description:
        'The transactions left without a payee, and the rules that lose an action or a value',
    }),
    warnings: z.array(z.enum(PAYEE_DELETION_WARNINGS)).meta({
      description:
        'RULE_ACTIONS_REMOVED: the actions that set the payee go; RULES_LEFT_WITHOUT_ACTIONS: a rule keeps no action; CONDITIONS_ON_DELETED_PAYEE: a condition tests no other payee and is shown as deleted; MERGE_SUGGESTED, only in the preview: something points to the payee, and a merge would keep it',
    }),
  })
  .meta({ id: 'PayeeDeletionPreview' });

export type PayeeDeletionPreview = z.infer<typeof payeeDeletionPreviewSchema>;

/** The confirmation of a deletion: what it changed when it ran. */
export const payeeDeletionResultSchema = payeeDeletionPreviewSchema.meta({
  id: 'PayeeDeletionResult',
});

export type PayeeDeletionResult = z.infer<typeof payeeDeletionResultSchema>;

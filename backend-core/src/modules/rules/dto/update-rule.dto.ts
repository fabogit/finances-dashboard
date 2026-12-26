import { z } from 'zod';
import {
  actionsSchema,
  conditionsOpSchema,
  conditionsSchema,
} from './rule-fields.js';

/**
 * Changing a rule: a list that is sent replaces the whole list, one that is
 * left out stays as it is, with its conditions on a deleted payee and even
 * with no action left. Its place in the order changes with
 * `POST /rules/:id/move`.
 */
export const updateRuleSchema = z
  .object({
    conditionsOp: conditionsOpSchema.optional(),
    conditions: conditionsSchema.optional(),
    actions: actionsSchema.optional(),
  })
  .meta({ id: 'UpdateRule' });

export type UpdateRuleDto = z.infer<typeof updateRuleSchema>;

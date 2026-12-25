import { z } from 'zod';
import {
  actionsSchema,
  conditionsOpSchema,
  conditionsSchema,
} from './rule-fields.js';

/** Creating a rule, at the end of the user's order (rules-payees.md § Rules). */
export const createRuleSchema = z
  .object({
    conditionsOp: conditionsOpSchema,
    conditions: conditionsSchema,
    actions: actionsSchema,
  })
  .meta({ id: 'CreateRule' });

export type CreateRuleDto = z.infer<typeof createRuleSchema>;

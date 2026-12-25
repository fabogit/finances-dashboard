import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';

/**
 * Where a rule goes. It names one neighbour, not the whole order, so that two
 * moves made at the same time both hold.
 */
export const moveRuleSchema = z
  .object({
    beforeRuleId: idSchema.nullable().meta({
      description:
        'The rule that follows it afterwards; null puts it at the end. Its own id leaves it where it is',
    }),
  })
  .meta({ id: 'MoveRule' });

export type MoveRuleDto = z.infer<typeof moveRuleSchema>;

import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';

/**
 * The target of a merge, for its preview and its confirmation. Required and
 * never null: a client that forgets it gets a 400, not a deletion.
 */
export const mergeRequestSchema = z
  .object({
    targetPayeeId: idSchema.meta({
      description:
        'The payee that receives the transactions, the rule conditions and the rule actions (D-91)',
    }),
  })
  .meta({ id: 'PayeeMergeRequest' });

export type MergeRequestDto = z.infer<typeof mergeRequestSchema>;

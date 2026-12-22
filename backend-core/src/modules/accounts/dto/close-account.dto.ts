import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';

/**
 * Closing an account (D-63): the account its balance moves to, needed when
 * the balance is not 0, and the category of the closing transfer, on its
 * on-budget side when it crosses the on/off-budget boundary (D-71). Both are
 * checked when given (D-143), and used only when there is a balance to move.
 */
export const closeAccountSchema = z
  .object({
    transferAccountId: idSchema.optional().meta({
      description:
        'The account the balance moves to, by a transfer dated today; needed when the balance is not 0',
    }),
    categoryId: idSchema.optional().meta({
      description:
        'The category of the on-budget side of a closing transfer that crosses the on/off-budget boundary (D-71); needed when an on-budget account closes into an off-budget one (D-147)',
    }),
  })
  .meta({ id: 'CloseAccount' });

export type CloseAccountDto = z.infer<typeof closeAccountSchema>;

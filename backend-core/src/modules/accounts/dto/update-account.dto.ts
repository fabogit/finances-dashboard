import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import {
  accountNameSchema,
  accountTypeSchema,
  institutionSchema,
} from './account-fields.js';

/**
 * Editing the descriptive fields of an account and its default import
 * template; `null` clears the institution or the template. The starting
 * balance has its own route. Unknown fields are dropped, as everywhere
 * (ADR-0010), except `isOnBudget`: it is named and refused, so a client that
 * tries to change it learns that it cannot (D-64, BAL-13) instead of seeing
 * the request accepted.
 */
export const updateAccountSchema = z
  .object({
    name: accountNameSchema.optional(),
    type: accountTypeSchema.optional(),
    institution: institutionSchema
      .nullable()
      .optional()
      .meta({ description: 'The bank or broker, for display; null clears it' }),
    defaultImportTemplateId: idSchema.nullable().optional().meta({
      description:
        'The import template used when an upload names none (D-43); null clears it',
    }),
    isOnBudget: z
      .never({
        error: 'cannot be changed after the account is created (D-64)',
      })
      .optional()
      .meta({
        description:
          'Refused: on-budget is fixed at creation; close the account and open a new one (D-64).',
      }),
  })
  .meta({ id: 'UpdateAccount' });

export type UpdateAccountDto = z.infer<typeof updateAccountSchema>;

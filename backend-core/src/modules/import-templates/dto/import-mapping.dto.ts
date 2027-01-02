import { z } from 'zod';
import {
  refuseWholeLayout,
  wholeTemplateFields,
} from './import-template-fields.js';

/**
 * A mapping made by hand for one file, not saved (#191): a template without a
 * name, with the same fields and the same rules, so that one that reads the
 * file can be saved as it is.
 */
export const importMappingSchema = z
  .object(wholeTemplateFields)
  .superRefine(refuseWholeLayout)
  .meta({ id: 'ImportMapping' });

export type ImportMappingDto = z.infer<typeof importMappingSchema>;

import { z } from 'zod';
import {
  refuseWholeLayout,
  templateNameSchema,
  wholeTemplateFields,
} from './import-template-fields.js';

/** Creating an import template, whole, with its category mappings. */
export const createImportTemplateSchema = z
  .object({ name: templateNameSchema, ...wholeTemplateFields })
  .superRefine(refuseWholeLayout)
  .meta({ id: 'CreateImportTemplate' });

export type CreateImportTemplateDto = z.infer<
  typeof createImportTemplateSchema
>;

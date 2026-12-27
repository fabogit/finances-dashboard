import { z } from 'zod';
import {
  bookedValueSchema,
  categoryMappingsSchema,
  dateFormatSchema,
  decimalSeparatorSchema,
  delimiterSchema,
  genericTextsSchema,
  headerSchema,
  importColumnsSchema,
  matchWindowDaysSchema,
  payeePrefixesSchema,
  refuseLayout,
  signConventionSchema,
  startRowSchema,
  templateNameSchema,
} from './import-template-fields.js';

/**
 * Changing an import template: what is sent replaces the whole value, the
 * columns and each list included; what is left out stays. Here two parts of
 * the request that do not agree are refused; the service checks the template
 * that the change would leave.
 */
export const updateImportTemplateSchema = z
  .object({
    name: templateNameSchema.optional(),
    columns: importColumnsSchema.optional().meta({
      description: 'Replaces the columns whole, with their filter',
    }),
    header: headerSchema.optional(),
    startRow: startRowSchema.nullable().optional(),
    delimiter: delimiterSchema.nullable().optional(),
    dateFormat: dateFormatSchema.optional(),
    decimalSeparator: decimalSeparatorSchema.optional(),
    signConvention: signConventionSchema.optional(),
    bookedValue: bookedValueSchema.nullable().optional(),
    matchWindowDays: matchWindowDaysSchema.optional(),
    payeePrefixes: payeePrefixesSchema.optional(),
    genericTexts: genericTextsSchema.optional(),
    categoryMappings: categoryMappingsSchema.optional(),
  })
  .superRefine(refuseLayout)
  .meta({ id: 'UpdateImportTemplate' });

export type UpdateImportTemplateDto = z.infer<
  typeof updateImportTemplateSchema
>;

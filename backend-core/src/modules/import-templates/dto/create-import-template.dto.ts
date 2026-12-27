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

/** Creating an import template, whole, with its category mappings. */
export const createImportTemplateSchema = z
  .object({
    name: templateNameSchema,
    columns: importColumnsSchema,
    header: headerSchema.optional(),
    startRow: startRowSchema.optional(),
    delimiter: delimiterSchema.optional(),
    dateFormat: dateFormatSchema,
    decimalSeparator: decimalSeparatorSchema,
    signConvention: signConventionSchema,
    bookedValue: bookedValueSchema.optional(),
    matchWindowDays: matchWindowDaysSchema.optional(),
    payeePrefixes: payeePrefixesSchema.optional(),
    genericTexts: genericTextsSchema.optional(),
    categoryMappings: categoryMappingsSchema.optional(),
  })
  .superRefine((template, context) =>
    refuseLayout(
      {
        ...template,
        header: template.header ?? [],
        startRow: template.startRow ?? null,
        bookedValue: template.bookedValue ?? null,
      },
      context,
    ),
  )
  .meta({ id: 'CreateImportTemplate' });

export type CreateImportTemplateDto = z.infer<
  typeof createImportTemplateSchema
>;

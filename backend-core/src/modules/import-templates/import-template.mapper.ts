import type { ImportTemplate } from '@prisma/client';
import { toNameKey } from '../../common/name-key.js';
import { importColumnsSchema } from './dto/import-template-fields.js';
import {
  type ImportTemplateResponse,
  importTemplateResponseSchema,
} from './dto/import-template-response.dto.js';
import type { ImportColumns } from './import-columns.js';
import type { TemplateLayout } from './template-layout.js';

/** A category of the bank and the category of the user it stands for (D-95). */
export interface CategoryMapping {
  bankCategory: string;
  categoryId: string;
}

/** A template with its category mappings, as the repository reads it. */
export interface TemplateWithMappings extends ImportTemplate {
  categoryMappings: CategoryMapping[];
}

/** The columns of a template: the database keeps them as JSON, with no type. */
export function columnsOf({
  columns,
}: Pick<ImportTemplate, 'columns'>): ImportColumns {
  return importColumnsSchema.parse(columns);
}

/** The parts of a saved template that must agree. */
export function layoutOf(template: ImportTemplate): TemplateLayout {
  return { ...template, columns: columnsOf(template) };
}

/** The response of a template, field by field rather than the row. */
export function toImportTemplateResponse(
  template: TemplateWithMappings,
): ImportTemplateResponse {
  const { decimalSeparator } = importTemplateResponseSchema.shape;
  return {
    id: template.id,
    name: template.name,
    columns: columnsOf(template),
    header: template.header,
    startRow: template.startRow,
    delimiter: template.delimiter,
    dateFormat: template.dateFormat,
    decimalSeparator: decimalSeparator.parse(template.decimalSeparator),
    signConvention: template.signConvention,
    bookedValue: template.bookedValue,
    matchWindowDays: template.matchWindowDays,
    payeePrefixes: template.payeePrefixes,
    genericTexts: template.genericTexts,
    categoryMappings: template.categoryMappings
      .map(({ bankCategory, categoryId }) => ({ bankCategory, categoryId }))
      .sort((a, b) =>
        toNameKey(a.bankCategory) < toNameKey(b.bankCategory) ? -1 : 1,
      ),
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

import type { ImportMappingDto } from '../../import-templates/dto/import-mapping.dto.js';
import type { ImportTemplateResponse } from '../../import-templates/dto/import-template-response.dto.js';

/** What the preview takes from a template, saved or made by hand for one file. */
export type PreviewTemplate = Pick<
  ImportTemplateResponse,
  | 'columns'
  | 'startRow'
  | 'delimiter'
  | 'dateFormat'
  | 'decimalSeparator'
  | 'signConvention'
  | 'bookedValue'
  | 'payeePrefixes'
  | 'genericTexts'
  | 'categoryMappings'
>;

/** A mapping made by hand as a template: what was left out is not there, as in a saved one. */
export function templateOfMapping(mapping: ImportMappingDto): PreviewTemplate {
  return {
    columns: mapping.columns,
    startRow: mapping.startRow ?? null,
    delimiter: mapping.delimiter ?? null,
    dateFormat: mapping.dateFormat,
    decimalSeparator: mapping.decimalSeparator,
    signConvention: mapping.signConvention,
    bookedValue: mapping.bookedValue ?? null,
    payeePrefixes: mapping.payeePrefixes ?? [],
    genericTexts: mapping.genericTexts ?? [],
    categoryMappings: mapping.categoryMappings ?? [],
  };
}

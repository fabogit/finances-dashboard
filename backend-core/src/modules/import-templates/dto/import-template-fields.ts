import { SignConvention } from '@prisma/client';
import { z } from 'zod';
import { idSchema } from '../../../common/id.schema.js';
import { toNameKey } from '../../../common/name-key.js';
import {
  noLoneSurrogate,
  noNulCharacter,
} from '../../../common/text.schema.js';
import { textKey } from '../../payees/imported-payee.js';
import { parseDateFormat } from '../date-format.js';
import { normalizeCell, normalizeHeader } from '../file-header.js';
import { ImportField } from '../import-columns.js';
import { layoutProblems, type TemplateLayout } from '../template-layout.js';

/** The longest name of a template, after trimming, as for an account or a payee. */
export const TEMPLATE_NAME_MAX_LENGTH = 100;

/** The longest text that a bank writes in a cell and a template repeats. */
export const BANK_TEXT_MAX_LENGTH = 100;

/** The most columns of a file: far more than a statement has. */
export const FILE_MAX_COLUMNS = 100;

/**
 * The last row where the data of a file without a header row can start: the
 * same 50 rows in which the parser looks for a header row (#190).
 */
export const START_ROW_MAX = 50;

/** The most wordings in each list of a template (D-158). */
export const WORDINGS_MAX = 50;

/**
 * The most category mappings of a template. With texts of one byte the largest
 * template is about 60 kB, inside the 100 kB of a JSON body; one full of
 * longer characters is answered 413.
 */
export const CATEGORY_MAPPINGS_MAX = 200;

/** The window of the approximate match when a template does not say it (D-88). */
export const MATCH_WINDOW_DEFAULT_DAYS = 7;

/** The widest window of the approximate match (D-88). */
export const MATCH_WINDOW_MAX_DAYS = 90;

/** The delimiters of a csv that the import reads. */
export const CSV_DELIMITERS = [',', ';', '\t', '|'] as const;

/** The separators of the decimals that the import reads. */
export const DECIMAL_SEPARATORS = [',', '.'] as const;

/** A text of the bank: compared as normalizeCell leaves it, never empty. */
const bankTextSchema = z
  .string()
  .overwrite(normalizeCell)
  .min(1)
  .max(BANK_TEXT_MAX_LENGTH)
  .check(noNulCharacter, noLoneSurrogate);

/** A template's name: trimmed, not empty, unique per user ignoring case (D-79). */
export const templateNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(TEMPLATE_NAME_MAX_LENGTH)
  .check(noNulCharacter)
  .meta({ example: 'Everyday bank' });

const columnNameSchema = bankTextSchema.meta({
  description:
    'The text of the header of the column, case included; the spaces around it do not count',
  example: 'Date',
});

const columnPositionSchema = z.int().min(1).max(FILE_MAX_COLUMNS).meta({
  description: 'The position of the column, from 1',
  example: 1,
});

/**
 * The message for a field that `columns` does not have. The one of Zod names
 * the key, which can be a text of the bank when a client swaps the two sides of
 * the map, and no message holds one.
 */
const UNKNOWN_FIELD_ERROR = 'has a field that does not exist';

/** Strict, so that a misspelled field is refused and not lost. */
const strictFields = <T extends z.core.$ZodLooseShape>(shape: T) =>
  z.strictObject(shape, {
    error: ({ code }) =>
      code === 'unrecognized_keys' ? UNKNOWN_FIELD_ERROR : undefined,
  });

/** The column of each field. */
const fieldsSchema = <T extends z.ZodType>(column: T) =>
  strictFields({
    [ImportField.DATE]: column,
    [ImportField.TIME]: column.optional(),
    [ImportField.DESCRIPTION]: column,
    [ImportField.PAYEE]: column.optional(),
    [ImportField.NOTES]: column.optional(),
    [ImportField.AMOUNT]: column.optional(),
    [ImportField.IN]: column.optional(),
    [ImportField.OUT]: column.optional(),
    [ImportField.FEE]: column.optional(),
    [ImportField.CURRENCY]: column.optional(),
    [ImportField.BANK_CATEGORY]: column.optional(),
    [ImportField.BANK_ID]: column.optional(),
    [ImportField.BOOKING_STATUS]: column.optional(),
  }).meta({
    description:
      'The column of each field. amount with SIGNED and SIGNED_FLIPPED, in and out with IN_OUT; the others are optional. A column gives one field, except that date and time can share theirs. fee is subtracted from the amount',
  });

const filterSchema = <T extends z.ZodType>(column: T) =>
  strictFields({
    column,
    value: bankTextSchema.meta({ example: 'Current' }),
  }).meta({
    description:
      'Only the rows with this value in this column, ignoring case, are read; the others are counted',
  });

/** The columns of a template, for a file with a header row or without one. */
export const importColumnsSchema = z
  .discriminatedUnion('hasHeader', [
    strictFields({
      hasHeader: z.literal(true),
      fields: fieldsSchema(columnNameSchema),
      filter: filterSchema(columnNameSchema).optional(),
    }),
    strictFields({
      hasHeader: z.literal(false),
      fields: fieldsSchema(columnPositionSchema),
      filter: filterSchema(columnPositionSchema).optional(),
    }),
  ])
  .meta({
    id: 'ImportColumns',
    description:
      'Where each field is: by the name of its column in a file with a header row, by its position in a file without one',
  });

/**
 * The header row, normalised here so that the saved one is always comparable
 * (normalizeHeader). A list of only empty cells is a mistake of the client, not
 * a way to say none.
 */
export const headerSchema = z
  .array(
    z
      .string()
      .overwrite(normalizeCell)
      .max(BANK_TEXT_MAX_LENGTH)
      .check(noNulCharacter, noLoneSurrogate),
  )
  .refine((cells) => cells.length === 0 || normalizeHeader(cells).length > 0, {
    error: 'every cell is empty',
  })
  .overwrite(normalizeHeader)
  .max(FILE_MAX_COLUMNS)
  .meta({
    description:
      'The cells of the header row of the file, as read, for the proposal of the template by exact match (D-83): without the spaces around them and the empty ones at the end. Empty: the template is never proposed',
    example: ['Date', 'Description', 'Amount'],
  });

/** The first row of data; only without a header row (template-layout.ts). */
export const startRowSchema = z.int().min(1).max(START_ROW_MAX).meta({
  description:
    'The first row of data, from 1, of a file without a header row; with one, the data start on the row after it',
});

/** The delimiter of a csv, one of CSV_DELIMITERS; an xlsx has none. */
export const delimiterSchema = z.enum(CSV_DELIMITERS).meta({
  description: 'The delimiter of a csv; not used for an xlsx',
});

/** A format that parseDateFormat reads (D-167), refused here and not on a file. */
export const dateFormatSchema = z
  .string()
  .refine((text) => parseDateFormat(text) !== null, {
    error:
      'not a format that the import reads: DD, MM and YYYY in any order, separated by / - . a space or nothing, and HH:mm or HH:mm:ss after a space or a T if the column has the time',
  })
  .meta({
    description:
      'How the dates are written: DD, MM and YYYY in any order, each with all its digits, separated by / - . a space or nothing; then, after a space or a T, HH:mm or HH:mm:ss when the column has the time too',
    example: 'DD/MM/YYYY',
  });

/** What separates the decimals of an amount, one of DECIMAL_SEPARATORS. */
export const decimalSeparatorSchema = z.enum(DECIMAL_SEPARATORS).meta({
  description: 'What separates the decimals of an amount',
});

/** Which columns hold the amount, and what their sign means. */
export const signConventionSchema = z.enum(SignConvention).meta({
  description:
    'SIGNED: one column, negative for money out; SIGNED_FLIPPED: one column, positive for money out; IN_OUT: a column for money in and one for money out',
});

/** The value of a booked row; required with a booking status column (D-165). */
export const bookedValueSchema = bankTextSchema.meta({
  description:
    'The value of the booking status column that means booked, compared ignoring case; the preview deselects a row with any other (D-85)',
  example: 'Booked',
});

/** The window of the approximate match, in days on each side (D-88). */
export const matchWindowDaysSchema = z
  .int()
  .min(1)
  .max(MATCH_WINDOW_MAX_DAYS)
  .meta({
    description:
      'Days before and after the date of a row for the approximate match of duplicates (D-88)',
    example: MATCH_WINDOW_DEFAULT_DAYS,
  });

/** Refuses, at its place in the list, an item with the key of an earlier one. */
const refuseRepeated =
  <T>(keyOf: (item: T) => string, path: string[] = []) =>
  (items: T[], context: z.RefinementCtx<T[]>): void => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = keyOf(item);
      if (seen.has(key)) {
        context.addIssue({
          code: 'custom',
          path: [index, ...path],
          message: 'is there twice, ignoring case',
        });
      }
      seen.add(key);
    });
  };

/** A list of the wordings of the bank (D-158): plain texts, never expressions. */
const wordingsSchema = z
  .array(bankTextSchema)
  .max(WORDINGS_MAX)
  .superRefine(refuseRepeated(textKey));

/** The wordings removed from the start of the imported payee (D-158). */
export const payeePrefixesSchema = wordingsSchema.meta({
  description:
    'What the bank writes before the name of the counterpart, removed from the imported payee, the longest first (D-158)',
  example: ['PAGAMENTO POS'],
});

/** The wordings that name nobody, compared with the whole text (D-158). */
export const genericTextsSchema = wordingsSchema.meta({
  description:
    'Whole texts of the bank that name nobody: no new payee is proposed from them (D-158)',
  example: ['STIPENDIO O PENSIONE'],
});

const MAPPING_FIELDS = {
  bankCategory: bankTextSchema.meta({
    description: 'The category as the bank writes it, compared ignoring case',
    example: 'Spesa supermercato',
  }),
  categoryId: idSchema.meta({
    description: 'A category of the user, never a group (D-27)',
  }),
};

/** The mappings whole: a list that is sent replaces the saved one (D-166). */
export const categoryMappingsSchema = z
  .array(z.object(MAPPING_FIELDS).meta({ id: 'ImportCategoryMappingInput' }))
  .max(CATEGORY_MAPPINGS_MAX)
  .superRefine(
    refuseRepeated(
      ({ bankCategory }) => toNameKey(bankCategory),
      ['bankCategory' satisfies keyof typeof MAPPING_FIELDS],
    ),
  )
  .meta({
    description:
      'The category of the user for each category of the bank, the last source of the category of a row (D-13)',
  });

/** Adds to a schema the problems of the parts that do not agree. */
export function refuseLayout(
  layout: Partial<TemplateLayout>,
  context: z.RefinementCtx,
): void {
  for (const { path, message } of layoutProblems(layout)) {
    context.addIssue({ code: 'custom', path, message });
  }
}

/** What a template written whole says, besides its name. */
export const wholeTemplateFields = {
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
};

/** As refuseLayout, for a template written whole: a part left out is not there. */
export function refuseWholeLayout(
  template: Omit<TemplateLayout, 'header' | 'startRow' | 'bookedValue'> &
    Partial<TemplateLayout>,
  context: z.RefinementCtx,
): void {
  refuseLayout(
    {
      ...template,
      header: template.header ?? [],
      startRow: template.startRow ?? null,
      bookedValue: template.bookedValue ?? null,
    },
    context,
  );
}

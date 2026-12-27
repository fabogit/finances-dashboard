import { z } from 'zod';
import {
  decimalSeparatorSchema,
  importColumnsSchema,
  signConventionSchema,
} from './import-template-fields.js';

/** An import template: how the files of a bank are written (D-15). */
export const importTemplateResponseSchema = z
  .object({
    id: z.uuid(),
    name: z.string().meta({ example: 'Everyday bank' }),
    columns: importColumnsSchema,
    header: z.array(z.string()).meta({
      description:
        'The cells of the header row of the file, for the proposal of the template by exact match (D-83). Empty: the template is never proposed',
      example: ['Date', 'Description', 'Amount'],
    }),
    startRow: z.int().min(1).nullable().meta({
      description:
        'The first row of data, from 1, of a file without a header row; null with one, whose data start on the row after it',
    }),
    delimiter: z.string().nullable().meta({
      description: 'The delimiter of a csv; null when not given',
      example: ';',
    }),
    dateFormat: z.string().meta({
      description: 'How the dates are written',
      example: 'DD/MM/YYYY',
    }),
    decimalSeparator: decimalSeparatorSchema,
    signConvention: signConventionSchema,
    bookedValue: z.string().nullable().meta({
      description:
        'The value of the booking status column that means booked, compared ignoring case (D-85); null without that column',
    }),
    matchWindowDays: z.int().min(1).meta({
      description:
        'Days before and after the date of a row for the approximate match of duplicates (D-88)',
    }),
    payeePrefixes: z.array(z.string()).meta({
      description:
        'What the bank writes before the name of the counterpart, removed from the imported payee (D-158)',
      example: ['PAGAMENTO POS'],
    }),
    genericTexts: z.array(z.string()).meta({
      description: 'Whole texts of the bank that name nobody (D-158)',
      example: ['STIPENDIO O PENSIONE'],
    }),
    categoryMappings: z
      .array(
        z
          .object({
            bankCategory: z.string().meta({
              description:
                'The category as the bank writes it, compared ignoring case',
              example: 'Spesa supermercato',
            }),
            categoryId: z.uuid(),
          })
          .meta({ id: 'ImportCategoryMapping' }),
      )
      .meta({
        description:
          'The category of the user for each category of the bank, by the category of the bank',
      }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'ImportTemplate' });

export type ImportTemplateResponse = z.infer<
  typeof importTemplateResponseSchema
>;

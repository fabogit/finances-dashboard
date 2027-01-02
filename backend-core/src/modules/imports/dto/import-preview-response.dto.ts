import { z } from 'zod';
import { BankFileErrorCode } from '../../../common/api-error-codes.js';
import { calendarDateSchema } from '../../../common/calendar-date.js';
import { centsSchema } from '../../../common/money.schema.js';
import { ImportField } from '../../import-templates/import-columns.js';
import { BankSheetType } from '../file/bank-sheet.js';
import { RowProblemCode } from '../file/import-row.js';
import {
  CategorySource,
  NotesSource,
  PayeeSource,
  PreviewRowStatus,
} from '../preview/row-preview.js';
import { TemplateChoice } from '../preview/template-choice.js';

const countSchema = z.int().min(0);

const fileSchema = z
  .object({
    type: z.enum(BankSheetType).meta({
      description: 'What the file is, by its content and not by its name',
    }),
    header: z.array(z.string()).meta({
      description:
        'The header row found with the template, to save it with a mapping made by hand. Empty without one, when no template was applied, and when a template cannot save it: over 100 columns, or a name over 100 characters',
      example: ['Date', 'Description', 'Amount'],
    }),
    firstDate: calendarDateSchema.nullable().meta({
      description:
        'The first date among the rows; null without one. With lastDate, how the user notices a file cut short',
    }),
    lastDate: calendarDateSchema
      .nullable()
      .meta({ description: 'The last date among the rows; null without one' }),
    hasMoreSheets: z.boolean().meta({
      description:
        'Whether another sheet of the workbook has data: only the first one is read',
    }),
  })
  .meta({ description: 'What the file holds' });

const templateSchema = z
  .object({
    choice: z.enum(TemplateChoice).meta({
      description:
        'What read the file: MAPPING, the one made by hand; CHOSEN, the template of the request; ACCOUNT_DEFAULT; HEADER_MATCH, proposed because it is the only one whose saved header is in the file (D-83); NONE: there are no rows, and the user chooses a template or maps the columns',
    }),
    id: z.uuid().nullable().meta({
      description: 'The template that read the file; null for MAPPING and NONE',
    }),
    name: z.string().nullable().meta({ description: 'Its name' }),
    candidates: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
      description:
        'The templates with the header of the file, when they are more than one: none is applied, because they can read the sign in opposite ways',
    }),
    skippedDefault: z.enum(BankFileErrorCode).nullable().meta({
      description:
        'Why the default template of the account could not read the file; null when it did, or was not tried',
    }),
  })
  .meta({ description: 'The template that read the file, and why that one' });

const sampleSchema = z.object({
  delimiter: z.string().nullable().meta({
    description: 'The delimiter these rows are read with; null for an xlsx',
    example: ';',
  }),
  rows: z.array(
    z.object({
      line: z.int().min(1).meta({
        description: 'The number of the row in the file, from 1',
      }),
      cells: z.array(z.string()).meta({
        description:
          'At most 100 cells; one over 100 characters is cut, since no template can name it',
      }),
    }),
  ),
});

const originalSchema = z
  .object({
    date: calendarDateSchema,
    time: z
      .string()
      .nullable()
      .meta({ description: 'HH:mm:ss', example: '10:30:00' }),
    amount: centsSchema.meta({
      description:
        'Cents, with the sign of the account, the fee already subtracted',
    }),
    description: z.string().meta({ description: 'The text of the bank' }),
    payee: z.string().nullable().meta({
      description: 'The payee column as the bank writes it',
    }),
    notes: z.string().nullable().meta({ description: 'The notes column' }),
    bankCategory: z.string().nullable().meta({
      description: 'The category of the bank',
    }),
    bankId: z.string().nullable().meta({
      description: 'The ID the bank gives to the transaction',
    }),
    bookingStatus: z.string().nullable().meta({
      description: 'The booking status as the bank writes it',
    }),
  })
  .partial()
  .meta({
    description:
      'The values read from the file. The confirmation sends these back, never the cells; one that could not be read is not here',
  });

const ruleIdSchema = z
  .uuid()
  .nullable()
  .meta({ description: 'The rule that gave it (D-13); null otherwise' });

const payeeSchema = z
  .object({
    id: z
      .uuid()
      .nullable()
      .meta({ description: 'Null for a payee to create, and for none' }),
    name: z.string().nullable().meta({ description: 'Null for none' }),
    source: z.enum(PayeeSource).meta({
      description:
        'RULE; NAME, the payee with the name of the imported payee (D-79); NEW, proposed and created only if the user accepts (D-22); NONE',
    }),
    ruleId: ruleIdSchema,
  })
  .nullable()
  .meta({ description: 'The payee; null in a row with an error' });

const categorySchema = z
  .object({
    id: z.uuid().nullable().meta({ description: 'Null for uncategorised' }),
    source: z.enum(CategorySource).meta({
      description:
        'RULE, PAYEE_DEFAULT, BANK_MAPPING, NONE: the first that gives one (D-13); always NONE off budget (D-96)',
    }),
    ruleId: ruleIdSchema,
  })
  .nullable()
  .meta({ description: 'The category; null in a row with an error' });

const notesSchema = z
  .object({
    value: z.string().nullable().meta({ description: 'Null for none' }),
    source: z.enum(NotesSource).meta({
      description:
        'RULE, FILE, NONE: a rule wins over the notes of the file, which stay in original',
    }),
    ruleId: ruleIdSchema,
  })
  .nullable()
  .meta({ description: 'The notes; null in a row with an error' });

const rowSchema = z
  .object({
    line: z.int().min(1).meta({
      description:
        'The number the user sees when opening the file: the row of Excel, or the line of the csv where the row starts',
    }),
    status: z.enum(PreviewRowStatus).meta({
      description:
        'NEW; ERROR, it cannot be read; BEFORE_STARTING_BALANCE, dated before the starting balance of the account (D-65)',
    }),
    isSelected: z.boolean().meta({
      description:
        'Whether the row starts selected for the import: a NEW one that the bank has booked',
    }),
    cells: z.array(z.string()).nullable().meta({
      description:
        'The cells as text, only to show the row: at most 100, and the long ones are cut when they are over 1,000 characters in all. Never null here; null in the preview that refuses a confirmation (#193), whose client already has them',
    }),
    original: originalSchema,
    problems: z
      .array(
        z.object({
          code: z
            .enum(RowProblemCode)
            .meta({ description: 'What is wrong (import.md § Errors)' }),
          field: z.enum(ImportField).nullable().meta({
            description:
              'The field to correct; null when it is the whole row, or the two amounts',
          }),
        }),
      )
      .meta({ description: 'What to correct; empty unless ERROR' }),
    importedPayee: z.string().nullable().meta({
      description:
        'The text of the bank for who was paid, from its column or cleaned from the description (D-22)',
      example: 'ESSELUNGA MILANO',
    }),
    payee: payeeSchema,
    category: categorySchema,
    notes: notesSchema,
    notBooked: z
      .object({
        bankStatus: z.string().nullable().meta({
          description: 'The status of the bank; null for an empty cell',
          example: 'Pending',
        }),
      })
      .nullable()
      .meta({
        description:
          'The label of a row that the bank has not booked yet (D-85); null for a booked one, for a template without that column, and in a row with an error',
      }),
  })
  .meta({ id: 'ImportPreviewRow' });

const totalsSchema = z
  .object({
    rows: countSchema.meta({ description: 'The rows shown' }),
    emptyRows: countSchema.meta({ description: 'The empty rows, not shown' }),
    filteredRows: countSchema.meta({
      description: 'The rows left out by the filter of the template, not shown',
    }),
    selected: countSchema.meta({ description: 'The rows that start selected' }),
    notBooked: countSchema.meta({ description: 'The rows not booked yet' }),
    byStatus: z
      .record(z.enum(PreviewRowStatus), countSchema)
      .meta({ description: 'The rows of each status' }),
  })
  .meta({ description: 'How many rows there are, by what happens to them' });

/** The preview of an import: what the file holds and what would be imported. Nothing is saved. */
export const importPreviewSchema = z
  .object({
    accountId: z.uuid(),
    file: fileSchema,
    template: templateSchema,
    samples: z.array(sampleSchema).meta({
      description:
        'Only with the choice NONE: the first 50 rows, to map the columns by hand. A csv has them once for each delimiter that gives at least two columns, and the user sees which is right; empty when none does',
    }),
    rows: z.array(rowSchema).meta({
      description:
        'The rows of the file, in its order, those with an error included',
    }),
    proposals: z
      .object({
        newPayees: z
          .array(
            z.object({
              name: z.string(),
              rows: countSchema.meta({
                description: 'The rows that would have it',
              }),
            }),
          )
          .meta({
            description:
              'The payees to create, each once; none is created here (D-22)',
          }),
      })
      .meta({ description: 'What the user is asked to accept' }),
    unmappedBankCategories: z
      .array(
        z.object({
          value: z
            .string()
            .meta({ description: 'As the bank writes it the first time' }),
          rows: countSchema.meta({ description: 'The rows that have it' }),
        }),
      )
      .meta({
        description:
          'The categories of the bank that the template does not map: the bank may have renamed one',
      }),
    totals: totalsSchema,
  })
  .meta({ id: 'ImportPreview' });

export type ImportPreview = z.infer<typeof importPreviewSchema>;

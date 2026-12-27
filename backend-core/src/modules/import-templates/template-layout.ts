import { SignConvention } from '@prisma/client';
import { parseDateFormat } from './date-format.js';
import { ImportColumns, ImportField } from './import-columns.js';

/** What a template says of the layout of a file: the parts that must agree. */
export interface TemplateLayout {
  columns: ImportColumns;
  /** The saved header row, normalised; empty for none. */
  header: readonly string[];
  startRow: number | null;
  signConvention: SignConvention;
  bookedValue: string | null;
  dateFormat: string;
}

/** Why a template cannot work: the field to correct, and what is wrong with it. */
export interface LayoutProblem {
  path: string[];
  message: string;
}

const COLUMNS = 'columns' satisfies keyof TemplateLayout;
const FIELDS = 'fields' satisfies keyof ImportColumns;
const FILTER_COLUMN = [
  'filter' satisfies keyof ImportColumns,
  'column' satisfies keyof NonNullable<ImportColumns['filter']>,
];

const atField = (field: ImportField, message: string): LayoutProblem => ({
  path: [COLUMNS, FIELDS, field],
  message,
});

const at = (field: keyof TemplateLayout, message: string): LayoutProblem => ({
  path: [field],
  message,
});

/**
 * Why the parts of a template do not work together, one problem for each
 * field to correct; empty when they do (import.md § Import templates). It
 * checks a template as it is created, the change of one, and the template that
 * the change would leave: a part that is `undefined` is not known, and the
 * rules that need it say nothing. The messages hold no text of the user,
 * because the message of a refused request reaches the log.
 */
export function layoutProblems(
  layout: Partial<TemplateLayout>,
): LayoutProblem[] {
  const { columns } = layout;
  if (columns === undefined) return [];
  return [
    ...amountProblems(columns, layout.signConvention),
    ...repeatedColumns(columns),
    ...startRowProblems(columns, layout.startRow),
    ...bookedValueProblems(columns, layout.bookedValue),
    ...dateFormatProblems(columns, layout.dateFormat),
    ...headerProblems(columns, layout.header),
  ];
}

/** The columns of the amount that a sign convention reads, and those it does not. */
function amountColumnsOf(signConvention: SignConvention): {
  needed: ImportField[];
  unused: ImportField[];
} {
  switch (signConvention) {
    case SignConvention.SIGNED:
    case SignConvention.SIGNED_FLIPPED:
      return {
        needed: [ImportField.AMOUNT],
        unused: [ImportField.IN, ImportField.OUT],
      };
    case SignConvention.IN_OUT:
      return {
        needed: [ImportField.IN, ImportField.OUT],
        unused: [ImportField.AMOUNT],
      };
  }
}

function amountProblems(
  { fields }: ImportColumns,
  signConvention: SignConvention | undefined,
): LayoutProblem[] {
  if (signConvention === undefined) return [];
  const { needed, unused } = amountColumnsOf(signConvention);
  return [
    ...needed
      .filter((field) => fields[field] === undefined)
      .map((field) => atField(field, `required with ${signConvention}`)),
    ...unused
      .filter((field) => fields[field] !== undefined)
      .map((field) => atField(field, `not used with ${signConvention}`)),
  ];
}

/** The fields that have a column, in the order of ImportField. */
function mappedFields({
  fields,
}: ImportColumns): { field: ImportField; column: string | number }[] {
  return Object.values(ImportField).flatMap((field) => {
    const column = fields[field];
    return column === undefined ? [] : [{ field, column }];
  });
}

/** One column gives one field; only the date and the time can share theirs. */
function repeatedColumns(columns: ImportColumns): LayoutProblem[] {
  const firstOf = new Map<string | number, ImportField>();
  const problems: LayoutProblem[] = [];
  for (const { field, column } of mappedFields(columns)) {
    const first = firstOf.get(column);
    if (first === undefined) {
      firstOf.set(column, field);
    } else if (first !== ImportField.DATE || field !== ImportField.TIME) {
      problems.push(atField(field, `the same column as ${first}`));
    }
  }
  return problems;
}

function startRowProblems(
  { hasHeader }: ImportColumns,
  startRow: number | null | undefined,
): LayoutProblem[] {
  if (startRow === undefined) return [];
  if (hasHeader && startRow !== null) {
    return [
      at('startRow', 'not used with a header row: the data start after it'),
    ];
  }
  if (!hasHeader && startRow === null) {
    return [at('startRow', 'required without a header row')];
  }
  return [];
}

function bookedValueProblems(
  { fields }: ImportColumns,
  bookedValue: string | null | undefined,
): LayoutProblem[] {
  if (bookedValue === undefined) return [];
  const hasStatus = fields.bookingStatus !== undefined;
  if (hasStatus && bookedValue === null) {
    return [at('bookedValue', 'required with a booking status column')];
  }
  if (!hasStatus && bookedValue !== null) {
    return [at('bookedValue', 'not used without a booking status column')];
  }
  return [];
}

function dateFormatProblems(
  { fields }: ImportColumns,
  dateFormat: string | undefined,
): LayoutProblem[] {
  // A format that cannot be read is refused by the schema of the field.
  const format = dateFormat === undefined ? null : parseDateFormat(dateFormat);
  if (format === null || fields.time === undefined) return [];
  const isTimeInDate = fields.time === fields.date;
  if (isTimeInDate && !format.hasTime) {
    return [
      at(
        'dateFormat',
        'must have the time, which is in the column of the date',
      ),
    ];
  }
  if (!isTimeInDate && format.hasTime) {
    return [
      at('dateFormat', 'must not have the time, which has its own column'),
    ];
  }
  return [];
}

/** Every column the template names must be in its header once, as in a file (#190). */
function headerProblems(
  columns: ImportColumns,
  header: readonly string[] | undefined,
): LayoutProblem[] {
  if (header === undefined || header.length === 0) return [];
  if (!columns.hasHeader) {
    return [at('header', 'not used for a file without a header row')];
  }
  const named = mappedFields(columns).map(({ field, column }) => ({
    path: [COLUMNS, FIELDS, field],
    column,
  }));
  if (columns.filter) {
    named.push({
      path: [COLUMNS, ...FILTER_COLUMN],
      column: columns.filter.column,
    });
  }
  return named.flatMap(({ path, column }) => {
    const times = header.filter((cell) => cell === column).length;
    if (times === 1) return [];
    return [
      {
        path,
        message:
          times === 0
            ? 'no column of the header has this name'
            : 'more than one column of the header has this name',
      },
    ];
  });
}
